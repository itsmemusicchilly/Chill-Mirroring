import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { connect } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { RTCPeerConnection, RtpHeader, RtpPacket, useH264, useOPUS } from 'werift';
import { openBridge } from '../src/main/bridge.ts';
import type { ComputerMessage, PhoneMessage } from '../src/shared/protocol.ts';

async function until(check: () => boolean, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!check()) {
    assert.ok(Date.now() < end, 'timed out waiting for event');
    await delay(5);
  }
}

async function fixture(t: TestContext) {
  const peer = new RTCPeerConnection({
    codecs: {
      video: [useH264({ payloadType: 96, parameters: 'packetization-mode=1;profile-level-id=42e01f;level-asymmetry-allowed=1' })],
      audio: [useOPUS({ payloadType: 111, rtcpFeedback: [{ type: 'nack' }] })],
    },
    iceServers: [], iceUseDefaultStunServer: false, iceGatheringCompletion: 'standard',
  });
  const packets: RtpPacket[] = [];
  peer.onTrack.subscribe(track => track.onReceiveRtp.subscribe(packet => packets.push(packet)));
  let linked = 0;
  let lost = 0;
  let ended = 0;
  const signals: Extract<PhoneMessage, { type: 'offer' | 'ice' }>[] = [];
  const bridge = await openBridge({
    onSignal: m => {
      signals.push(m);
      if (m.type === 'ice' && peer.remoteDescription) void peer.addIceCandidate({ candidate: m.candidate,
        sdpMid: m.sdpMid ?? undefined, sdpMLineIndex: m.sdpMLineIndex ?? undefined }).catch(() => {});
    }, onLinked: () => linked++, onPictureEnd: () => ended++, onLinkLost: () => lost++,
  });
  t.after(async () => { await bridge.close(); await peer.close(); });
  const pending: ComputerMessage[] = [];
  peer.onIceCandidate.subscribe(candidate => {
    if (candidate) pending.push({ type: 'ice', candidate: candidate.candidate, sdpMid: candidate.sdpMid ?? null, sdpMLineIndex: candidate.sdpMLineIndex ?? null });
    for (const m of pending.splice(0)) bridge.handle(m);
  });
  await until(() => signals.some(m => m.type === 'offer'));
  const offer = signals.find(m => m.type === 'offer')!;
  await peer.setRemoteDescription(offer);
  for (const m of signals) if (m.type === 'ice') {
    await peer.addIceCandidate({ candidate: m.candidate, sdpMid: m.sdpMid ?? undefined, sdpMLineIndex: m.sdpMLineIndex ?? undefined });
  }
  await peer.setLocalDescription(await peer.createAnswer());
  bridge.handle({ type: 'answer', sdp: peer.localDescription!.sdp });
  await until(() => peer.connectionState === 'connected' && linked === 1);
  return { peer, bridge, packets, get linked() { return linked; }, get lost() { return lost; }, get ended() { return ended; } };
}

function framed(sequenceNumber: number, timestamp: number, ssrc: number, payloadType = 96) {
  const packet = new RtpPacket(new RtpHeader({ sequenceNumber, timestamp, ssrc, payloadType }), Buffer.from([sequenceNumber & 255])).serialize();
  const length = Buffer.alloc(2);
  length.writeUInt16BE(packet.length);
  return Buffer.concat([length, packet]);
}

async function socket(t: TestContext, port: number) {
  const client = connect(port, '127.0.0.1');
  t.after(() => client.destroy());
  await once(client, 'connect');
  return client;
}

test('packets split over reads arrive whole and in order', async t => {
  const f = await fixture(t);
  const client = await socket(t, f.bridge.picturePort);
  client.setNoDelay(true);
  const first = framed(10, 100, 2);
  const second = framed(11, 3100, 2);
  client.write(Buffer.concat([first, second.subarray(0, 1)]));
  await until(() => f.packets.length === 1);
  client.write(second.subarray(1));
  await until(() => f.packets.length === 2);
  assert.deepEqual(f.packets.map(p => p.payload[0]), [10, 11]);
  assert.equal(f.packets[1]!.header.sequenceNumber, (f.packets[0]!.header.sequenceNumber + 1) & 65535);
  client.end();
  await until(() => f.ended === 1);
});

test('a new sender continues the numbers', async t => {
  const f = await fixture(t);
  const first = await socket(t, f.bridge.soundPort);
  first.write(framed(65535, 100, 5, 111));
  await until(() => f.packets.length === 1);
  first.end();
  await once(first, 'close');
  const second = await socket(t, f.bridge.soundPort);
  second.write(framed(171, 400000, 9, 111));
  await until(() => f.packets.length === 2);
  const [a, b] = f.packets.map(p => p.header);
  assert.equal(b!.ssrc, a!.ssrc);
  assert.equal(b!.sequenceNumber, (a!.sequenceNumber + 1) & 65535);
  const elapsed = (b!.timestamp - a!.timestamp) >>> 0;
  assert.ok(elapsed > 0 && elapsed < 48000);
});

test('the ports are only open on this computer', async t => {
  const f = await fixture(t);
  for (const port of [f.bridge.picturePort, f.bridge.soundPort]) {
    const client = connect(port, '127.0.0.2');
    t.after(() => client.destroy());
    await assert.rejects(once(client, 'connect'), { code: 'ECONNREFUSED' });
  }
});

test('losing the page is reported', async t => {
  const f = await fixture(t);
  await f.peer.close();
  await until(() => f.lost === 1, 18000);
  assert.equal(f.linked, 1);
});
