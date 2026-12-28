import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { NetworkInterfaceInfo } from 'node:os';
import { lanAddresses, lanRecords } from '../src/main/discovery.ts';

const v4 = (address: string, internal = false) =>
  ({ address, family: 'IPv4', internal, netmask: '255.255.255.0', mac: '02:00:00:00:00:01', cidr: null }) as NetworkInterfaceInfo;
const v6 = (address: string) => ({ ...v4(address), family: 'IPv6', scopeid: 2 }) as NetworkInterfaceInfo;

const cards = {
  lo: [v4('127.0.0.1', true)],
  'br-c30536c9bac2': [v4('10.201.1.1'), v6('fe80::1')],
  docker0: [v4('172.17.0.1')],
  wg0: [v4('10.7.0.1')],
  tailscale0: [v4('100.101.183.88')],
  wlp4s0: [v4('192.168.1.20'), v6('fe80::2')],
  enp3s0: [v4('10.0.0.5')],
};

test('only Wi-Fi and cable addresses are offered to phones, not containers or VPNs', () => {
  assert.deepEqual(lanAddresses(cards), ['192.168.1.20', '10.0.0.5']);
});

test('virtual cards on Windows and VPNs on a Mac are not offered to phones', () => {
  assert.deepEqual(lanAddresses({
    'vEthernet (Default Switch)': [v4('172.20.0.1')],
    'VMware Network Adapter VMnet8': [v4('192.168.183.1')],
    'VirtualBox Host-Only Network': [v4('192.168.56.1')],
    utun4: [v4('10.8.0.2')], bridge100: [v4('192.168.64.1')],
    'Wi-Fi': [v4('192.168.1.20')], Ethernet: [v4('10.0.0.5')], en0: [v4('192.168.1.21')],
  }), ['192.168.1.20', '10.0.0.5', '192.168.1.21']);
});

test('the announcement drops every address a phone cannot use and keeps the rest', () => {
  const srv = { type: 'SRV', name: 'pc._chillmirroring._tcp.local', data: {} };
  const records = [srv, ...['192.168.1.20', '10.201.1.1'].map(data => ({ type: 'A', name: 'pc.local', data })),
    { type: 'AAAA', name: 'pc.local', data: 'fe80::2' }];
  assert.deepEqual(lanRecords(records, ['192.168.1.20']), [srv, records[1]]);
});
