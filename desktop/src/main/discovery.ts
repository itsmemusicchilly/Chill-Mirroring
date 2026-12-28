import Bonjour from 'bonjour-service';
import type { EventEmitter } from 'node:events';
import { networkInterfaces } from 'node:os';

// The addresses a phone on the same network can reach: no containers, VPNs or virtual machines.
export function lanAddresses(all = networkInterfaces()): string[] {
  const cards = Object.entries(all)
    .filter(([name]) => !/docker|bridge|veth|virbr|virtualbox|vmware|tailscale|wireguard|^utun|^(?:br[-\d]|wg(?:\d|[-_])|tun|tap)/i.test(name))
    .sort(([a], [b]) => Number(!/^(en|eth|wl|wlan|wi)/i.test(a)) - Number(!/^(en|eth|wl|wlan|wi)/i.test(b)));
  return [...new Set(cards.flatMap(([, entries]) => (entries ?? [])
    .filter(entry => entry.family === 'IPv4' && !entry.internal &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address))
    .map(entry => entry.address)))];
}

type DnsRecord = { type: string; name: string; data?: unknown };
export function lanRecords(records: DnsRecord[], addresses: string[]): DnsRecord[] {
  return records.filter(r => r.type !== 'AAAA' && (r.type !== 'A' || addresses.includes(r.data as string)));
}

export function advertise(o: { name: string; computerId: string; port: number }): () => void {
  const log = (error: unknown) => console.error('Chill Mirroring discovery failed', error);
  let bonjour: Bonjour | undefined;
  function stop() {
    const instance = bonjour;
    bonjour = undefined;
    if (!instance) return;
    try {
      instance.unpublishAll((error?: Error) => {
        if (error) log(error);
        try { instance.destroy(); } catch (error) { log(error); }
      });
    } catch (error) {
      log(error);
      try { instance.destroy(); } catch (error) { log(error); }
    }
  }
  try {
    bonjour = new Bonjour({}, log);
    // bonjour-service 1.4 forwards response errors to its callback, but its
    // multicast-dns emitter exposes socket and membership failures separately.
    type SendCallback = (error?: Error) => void;
    type Send = (packet: unknown, destination?: unknown, callback?: SendCallback) => void;
    const { server: { mdns } } = bonjour as unknown as {
      server: { mdns: EventEmitter & { send: Send } };
    };
    mdns.on('error', log);
    mdns.on('warning', log);
    // The registry's probe and announcement callbacks ignore send failures.
    const send = mdns.send.bind(mdns);
    mdns.send = (packet, destination, callback) => {
      const done = typeof destination === 'function' ? destination as SendCallback : callback;
      const address = typeof destination === 'function' ? undefined : destination;
      send(packet, address, error => {
        if (error) log(error);
        done?.(error);
      });
    };
    const service = bonjour.publish({
      name: o.name, type: 'chillmirroring', protocol: 'tcp', port: o.port,
      txt: { v: '1', id: o.computerId },
      // Its own name, so it can't clash with the one the system announces.
      host: `chill-${o.computerId}.local`,
    });
    // The library announces every network card, and a phone may pick one it can't reach.
    const announced = service as unknown as { records(): DnsRecord[] };
    const records = announced.records.bind(service);
    announced.records = () => lanRecords(records(), lanAddresses());
    service.on('error', log);
  } catch (error) {
    log(error);
    stop();
  }
  return stop;
}
