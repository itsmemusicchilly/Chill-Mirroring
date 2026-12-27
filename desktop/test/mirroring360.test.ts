import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { randomBytes, randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import type { Socket as Udp } from 'node:dgram';
import { connect, createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { RTCPeerConnection, RtpPacket, useH264, useOPUS } from 'werift';
import { deviceId } from '../src/main/airplay.ts';
import type { AirplayEvent } from '../src/main/airplay.ts';
import { packetize, startMirroring360 } from '../src/main/mirroring360.ts';
import type { Mirroring360, SoundEvent } from '../src/main/mirroring360.ts';
import type { ServerEvent } from '../src/main/server.ts';
import type { ComputerMessage, PhoneMessage } from '../src/shared/protocol.ts';
import { avcc, connectMirroring360, packet, post, u32 } from './fake-mirroring360.ts';
import type { FakeMirroring360 } from './fake-mirroring360.ts';

type Event = ServerEvent | AirplayEvent | SoundEvent;
type Page = { peer: RTCPeerConnection; packets: RtpPacket[]; queue: Promise<void>; answered: boolean; held: ComputerMessage[] };

const sps = Buffer.from([0x67, 0x42, 0xe0, 0x1f, 0xda, 0x01]);
const pps = Buffer.from([0x68, 0xce, 0x3c, 0x80]);
const settings = packet(1, avcc([sps], [pps]));
const nal = (type: number, length: number) => Buffer.concat([Buffer.from([0x60 | type]), randomBytes(length - 1)]);
const picture = (...nals: Buffer[]) => packet(0, Buffer.concat(nals.flatMap(n => [u32(n.length), n])));
const idOf = (raw: string) => deviceId(`mirroring360/${raw}`);

async function until(check: () => boolean, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!check()) {
    assert.ok(Date.now() < end, 'timed out waiting for event');
    await delay(5);
  }
}

function within<T>(promise: Promise<T>, ms = 5000) {
  return Promise.race([promise, delay(ms, null, { ref: false }).then(() => { throw new Error('timed out'); })]);
}

function watch(promise: Promise<unknown>) {
  const state = { done: false };
  promise.then(() => { state.done = true; }, () => {});
  return state;
}

async function freePort() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

function raw(t: TestContext, port: number, data: string | Buffer) {
  const socket = connect(port, '127.0.0.1');
  t.after(() => socket.destroy());
  socket.on('error', () => {});
  const closed = new Promise<void>(resolve => socket.once('close', () => resolve()));
  socket.write(data);
  return closed;
}

// Rebuilds the units a phone sent: one list per timestamp, with fragments joined.
function pictures(packets: RtpPacket[]) {
  const result: Buffer[][] = [];
  let timestamp: number | undefined;
  let fragment = Buffer.alloc(0);
  for (const { header, payload } of packets) {
    if (header.timestamp !== timestamp) {
      result.push([]);
      timestamp = header.timestamp;
    }
    const nals = result[result.length - 1]!;
    if ((payload[0]! & 31) !== 28) nals.push(payload);
    else {
      if (payload[1]! & 0x80) fragment = Buffer.from([(payload[0]! & 0xe0) | (payload[1]! & 31)]);
      fragment = Buffer.concat([fragment, payload.subarray(2)]);
      if (payload[1]! & 0x40) nals.push(fragment);
    }
  }
  return result;
}

function bindUdp(address: string, port = 0) {
  return new Promise<Udp>((resolve, reject) => {
    const socket = createSocket('udp4');
    socket.once('error', error => {
      try { socket.close(); } catch { /* never opened */ }
      reject(error);
    });
    socket.bind(port, address, () => resolve(socket));
  });
}

async function udp(t: TestContext, address = '127.0.0.1', port = 0) {
  const socket = await bindUdp(address, port);
  t.after(() => socket.close());
  return socket;
}

async function freeSoundPort() {
  for (;;) {
    const base = 30000 + randomInt(10000);
    const opened = await Promise.allSettled([0, 1, 2].map(n => bindUdp('0.0.0.0', base + n)));
    for (const result of opened) if (result.status === 'fulfilled') result.value.close();
    if (opened.every(result => result.status === 'fulfilled')) return base;
  }
}

const rtp = (sequence: number, payload = Buffer.from([sequence & 255, sequence >> 8, 7, 7]), type = 96, version = 2) =>
  Buffer.concat([Buffer.from([version << 6, type, sequence >> 8, sequence & 255, 0, 0, 0, 0, 0, 0, 0, 1]), payload]);
const sendTo = (socket: Udp, port: number, data: Buffer) =>
  new Promise<void>((resolve, reject) => socket.send(data, port, '127.0.0.1', error => error ? reject(error) : resolve()));

async function fixture(t: TestContext, o: { page?: boolean; soundPort?: number; timings?: Parameters<typeof startMirroring360>[0]['timings'] } = {}) {
  const events: Event[] = [];
  const pictured: string[] = [];
  const pages = new Map<string, Page>();
  const port = await freePort();
  let m!: Mirroring360;

  function signal(slot: string, message: Extract<PhoneMessage, { type: 'offer' | 'ice' }>) {
    let page = pages.get(slot);
    if (!page) {
      const peer = new RTCPeerConnection({
        codecs: {
          video: [useH264({ payloadType: 96, parameters: 'packetization-mode=1;profile-level-id=42e01f;level-asymmetry-allowed=1' })],
          audio: [useOPUS({ payloadType: 111, rtcpFeedback: [{ type: 'nack' }] })],
        },
        iceServers: [], iceUseDefaultStunServer: false, iceGatheringCompletion: 'standard',
      });
      const created: Page = { peer, packets: [], queue: Promise.resolve(), answered: false, held: [] };
      peer.onTrack.subscribe(track => track.onReceiveRtp.subscribe(rtp => created.packets.push(rtp)));
      peer.onIceCandidate.subscribe(candidate => {
        if (!candidate) return;
        const ice: ComputerMessage = { type: 'ice', candidate: candidate.candidate, sdpMid: candidate.sdpMid ?? null, sdpMLineIndex: candidate.sdpMLineIndex ?? null };
        if (created.answered) m.send(slot, ice);
        else created.held.push(ice);
      });
      pages.set(slot, created);
      page = created;
    }
    const current = page;
    current.queue = current.queue.then(async () => {
      if (message.type === 'offer') {
        await current.peer.setRemoteDescription(message);
        await current.peer.setLocalDescription(await current.peer.createAnswer());
        m.send(slot, { type: 'answer', sdp: current.peer.localDescription!.sdp });
        current.answered = true;
        for (const ice of current.held.splice(0)) m.send(slot, ice);
      } else {
        await current.peer.addIceCandidate({
          candidate: message.candidate, sdpMid: message.sdpMid ?? undefined, sdpMLineIndex: message.sdpMLineIndex ?? undefined,
        });
      }
    }).catch(() => {});
  }

  const soundPort = o.soundPort ?? await freeSoundPort();
  m = await startMirroring360({
    port, soundPort, timings: o.timings, onPicture: address => pictured.push(address),
    onEvent(e) {
      events.push(e);
      if (e.kind === 'slot-signal' && o.page !== false) signal(e.slot, e.message);
    },
  });
  t.after(async () => {
    await m.close();
    await Promise.all([...pages.values()].map(page => page.peer.close()));
  });
  return {
    m, port, soundPort, events, pages, pictured,
    sounds: () => events.filter((e): e is SoundEvent => e.kind === 'sound'),
    // What the page is told, without the signalling in between.
    kinds: () => events.map(e => e.kind).filter(kind => kind !== 'slot-signal'),
    async request(name: string) {
      const find = () => events.find((e): e is Extract<Event, { kind: 'request' }> => e.kind === 'request' && e.name === name);
      await until(() => find() !== undefined);
      return find()!;
    },
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

// A phone that is accepted, answered and has asked for its stream.
async function live(t: TestContext, f: Fixture, o: { name: string; deviceId?: string }) {
  const phone = await connectMirroring360({ port: f.port, ...o });
  t.after(() => phone.socket.destroy());
  f.m.accept((await f.request(o.name)).connId);
  await within(phone.answered, 15000);
  const id = idOf(phone.deviceId);
  const connected = f.events.filter((e): e is Extract<Event, { kind: 'connected' }> => e.kind === 'connected' && e.deviceId === id).at(-1)!;
  const slot = connected.slot!;
  const page = f.pages.get(slot)!;
  await until(() => page.peer.connectionState === 'connected');
  phone.socket.write(post());
  return { phone, id, slot, page };
}

test('the answer is not complete before the page is linked, and leaving then ends only the slot', async t => {
  const f = await fixture(t, { page: false });
  const phone = await connectMirroring360({ port: f.port, name: 'Ann' });
  const request = await f.request('Ann');
  const answered = watch(phone.answered);
  await delay(300);
  assert.equal(answered.done, false);

  f.m.accept(request.connId);
  await until(() => f.events.some(e => e.kind === 'slot-signal' && e.message.type === 'offer'));
  await delay(300);
  assert.equal(answered.done, false);
  assert.ok(!f.events.some(e => e.kind === 'connected'));

  phone.socket.destroy();
  await until(() => f.events.some(e => e.kind === 'slot-gone'));
  await delay(100);
  assert.deepEqual(f.kinds(), ['request', 'slot-gone']);
});

test('a waiting phone keeps getting pieces of the answer, never all of it', async t => {
  const f = await fixture(t, { timings: { holdMs: 30 } });
  const phone = await connectMirroring360({ port: f.port });
  t.after(() => phone.stop());
  let received = '';
  phone.socket.on('data', chunk => { received += chunk; });
  const { connId } = await f.request('Test phone');
  await until(() => received.split('\r\n').length > 4);
  assert.match(received, /^HTTP\/1\.1 200 OK\r\n/);
  assert.ok(!received.includes('\r\n\r\n'));
  f.m.accept(connId);
  assert.match(await within(phone.answered), /<key>width<\/key><integer>1600<\/integer>/);
  const length = received.length;
  await delay(150);
  assert.equal(received.length, length, 'nothing may follow the answer');
});

test('the answer comes after connected, and says what the phone needs', async t => {
  const f = await fixture(t);
  const phone = await connectMirroring360({ port: f.port, name: 'Ann' });
  const request = await f.request('Ann');
  f.m.accept(request.connId);
  const answer = await within(phone.answered, 15000);
  assert.deepEqual(f.kinds(), ['request', 'connected']);
  const signal = f.events.find((e): e is Extract<Event, { kind: 'slot-signal' }> => e.kind === 'slot-signal')!;
  assert.deepEqual(f.events.find(e => e.kind === 'connected'), {
    kind: 'connected', deviceId: idOf('0xBC:ED:D8:40:B2:7D'), name: 'Ann', audio: false, slot: signal.slot,
  });
  assert.match(answer, /^HTTP\/1\.1 200 OK\r\n/);
  assert.match(answer, /Content-Type: text\/x-apple-plist\+xml\r\n/);
  assert.match(answer, /Server: AirTunes\/150\.33\r\n/);
  assert.match(answer, /<key>height<\/key><integer>1600<\/integer>/);
  assert.match(answer, /<key>refreshRate<\/key><real>0\.016666666666666666<\/real>/);
  assert.match(answer, /<key>version<\/key><string>150\.33<\/string>/);
});

test('pictures arrive as RTP and decode back to the same units', async t => {
  const f = await fixture(t);
  const a = await live(t, f, { name: 'Ann' });
  const idr = nal(5, 3000);
  const sei = nal(6, 40);
  const small = nal(1, 500);
  const exact = nal(1, 1200);
  const over = nal(1, 1201);
  const frames = [[sei, idr], [small], [exact], [over]];
  a.phone.socket.write(Buffer.concat([settings, ...frames.map(nals => picture(...nals)), packet(2)]));
  const total = frames.reduce((n, nals) => n + packetize(nals, [sps, pps], 0, { ssrc: 1, sequence: 0 }).length, 0);
  await until(() => a.page.packets.length >= total);
  await delay(100);
  assert.equal(a.page.packets.length, total);
  assert.deepEqual(pictures(a.page.packets), [[sps, pps, sei, idr], [small], [exact], [over]]);
  const stamps = [...new Set(a.page.packets.map(p => p.header.timestamp))];
  assert.equal(stamps.length, 4);
  assert.ok(stamps.every((stamp, i) => i === 0 || ((stamp - stamps[i - 1]!) >>> 0) < 2 ** 31));
});

test('a new size sends new settings and the next full picture follows them', async t => {
  const f = await fixture(t);
  const a = await live(t, f, { name: 'Ann' });
  const sps2 = Buffer.from([0x67, 0x42, 0xe0, 0x28, 0xaa, 0x02]);
  const pps2 = Buffer.from([0x68, 0xce, 0x3c, 0x81]);
  const first = nal(5, 100);
  const second = nal(5, 100);
  a.phone.socket.write(Buffer.concat([settings, picture(first), packet(1, avcc([sps2], [pps2], 2)),
    packet(0, Buffer.concat([Buffer.from([0, second.length]), second]))]));
  await until(() => pictures(a.page.packets).length === 2 && pictures(a.page.packets)[1]!.length === 3);
  assert.deepEqual(pictures(a.page.packets), [[sps, pps, first], [sps2, pps2, second]]);
});

test('leaving while waiting gives request-gone', async t => {
  const f = await fixture(t);
  const phone = await connectMirroring360({ port: f.port, name: 'Ann' });
  const request = await f.request('Ann');
  phone.socket.destroy();
  await until(() => f.events.some(e => e.kind === 'request-gone'));
  assert.deepEqual(f.events.filter(e => e.kind === 'request-gone'), [{ kind: 'request-gone', connId: request.connId }]);
  f.m.accept(request.connId);
  await delay(100);
  assert.deepEqual(f.kinds(), ['request', 'request-gone']);
});

test('decline closes the connection and says nothing more', async t => {
  const f = await fixture(t);
  const phone = await connectMirroring360({ port: f.port, name: 'Ann' });
  const request = await f.request('Ann');
  f.m.decline(request.connId);
  await within(phone.closed);
  await delay(100);
  assert.deepEqual(f.kinds(), ['request']);
});

test('bad requests are refused without breaking another phone', async t => {
  const f = await fixture(t);
  const good = await connectMirroring360({ port: f.port, name: 'Good' });
  const request = await f.request('Good');
  const agent = 'User-Agent: Mirroring360/1.1.9.2\r\n';
  const id = 'X-Apple-Device-ID: 0xBC:ED:D8:40:B2:7E\r\n';
  const get = (headers: string) => `GET /stream.xml HTTP/1.1\r\n${headers}Content-Length: 0\r\n\r\n`;
  const bad: [string, string][] = [
    ['wrong user agent', get(`User-Agent: Mozilla/5.0\r\n${id}`)],
    ['no user agent', get(id)],
    ['no device id', get(agent)],
    ['bad device id', get(`${agent}X-Apple-Device-ID: 0xBC:ED\r\n`)],
    ['wrong path', `GET /other HTTP/1.1\r\n${agent}${id}Content-Length: 0\r\n\r\n`],
    ['a body on the request', `GET /stream.xml HTTP/1.1\r\n${agent}${id}Content-Length: 5\r\n\r\nhello`],
    ['oversized head', get(`${agent}${id}X-Junk: ${'a'.repeat(20000)}\r\n`)],
    ['a head that never ends', `GET /stream.xml HTTP/1.1\r\n${'X-Junk: a\r\n'.repeat(3000)}`],
    ['garbage', 'hello\r\n\r\n'],
  ];
  for (const [label, data] of bad) {
    await within(raw(t, f.port, data), 5000).catch(() => assert.fail(`${label} was not refused`));
  }
  assert.deepEqual(f.kinds(), ['request']);
  f.m.accept(request.connId);
  await within(good.answered, 15000);
});

test('bad data from a live phone ends only that phone', async t => {
  const f = await fixture(t);
  const other = await live(t, f, { name: 'Bee', deviceId: '0xBC:ED:D8:40:B2:01' });
  const cases: [string, Buffer][] = [
    ['a payload over the limit', packet(0, Buffer.alloc(0), 8 * 1024 * 1024 + 1)],
    ['a unit longer than its picture', Buffer.concat([settings, packet(0, Buffer.concat([u32(100), nal(1, 10)]))])],
    ['an empty unit', Buffer.concat([settings, packet(0, u32(0))])],
    ['broken settings', packet(1, Buffer.from([1, 2, 3]))],
    ['a picture before any settings', picture(nal(1, 10))],
  ];
  for (const [i, [label, data]] of cases.entries()) {
    const a = await live(t, f, { name: `Ann ${i}`, deviceId: `0xBC:ED:D8:40:B2:1${i}` });
    a.phone.socket.write(data);
    await within(a.phone.closed);
    await until(() => f.events.some(e => e.kind === 'slot-gone' && e.slot === a.slot));
    const mine = f.events.filter(e => (e.kind === 'stopped' && e.deviceId === a.id) || (e.kind === 'slot-gone' && e.slot === a.slot));
    assert.deepEqual(mine.map(e => e.kind), ['stopped', 'slot-gone'], label);
  }
  assert.ok(!f.events.some(e => (e.kind === 'stopped' && e.deviceId === other.id) || (e.kind === 'slot-gone' && e.slot === other.slot)));
  const before = other.page.packets.length;
  other.phone.socket.write(Buffer.concat([settings, picture(nal(5, 300))]));
  await until(() => other.page.packets.length > before);
});

test('a silent phone ends after the idle time, and keep-alives prevent it', async t => {
  const f = await fixture(t, { timings: { idleMs: 400 } });
  const a = await live(t, f, { name: 'Ann' });
  const closed = watch(a.phone.closed);
  for (let i = 0; i < 6; i++) {
    a.phone.socket.write(packet(2));
    await delay(150);
  }
  assert.equal(closed.done, false);
  await within(a.phone.closed);
  await until(() => f.events.some(e => e.kind === 'slot-gone'));
  assert.deepEqual(f.kinds(), ['request', 'connected', 'stopped', 'slot-gone']);
});

test('slow phones are dropped', async t => {
  const f = await fixture(t, { timings: { firstMs: 200, waitMs: 400, streamMs: 400 } });
  await within(raw(t, f.port, 'GET /stream.xml HTTP/1.1\r\n'));
  assert.deepEqual(f.kinds(), []);

  const waiting = await connectMirroring360({ port: f.port, name: 'Waiting' });
  const request = await f.request('Waiting');
  await within(waiting.closed);
  assert.deepEqual(f.events.filter(e => e.kind === 'request-gone'), [{ kind: 'request-gone', connId: request.connId }]);

  const slow = await connectMirroring360({ port: f.port, name: 'Slow' });
  t.after(() => slow.socket.destroy());
  f.m.accept((await f.request('Slow')).connId);
  await within(slow.answered, 15000);
  await within(slow.closed);
  await until(() => f.events.some(e => e.kind === 'slot-gone'));
  assert.deepEqual(f.kinds(), ['request', 'request-gone', 'request', 'connected', 'stopped', 'slot-gone']);
});

test('at most three phones wait, and asking again replaces the old request', async t => {
  const f = await fixture(t);
  const phones: FakeMirroring360[] = [];
  for (let i = 0; i < 3; i++) {
    phones.push(await connectMirroring360({ port: f.port, name: `Phone ${i}`, deviceId: `0xBC:ED:D8:40:B2:2${i}` }));
    await f.request(`Phone ${i}`);
  }
  const fourth = await connectMirroring360({ port: f.port, name: 'Phone 3', deviceId: '0xBC:ED:D8:40:B2:23' });
  await within(fourth.closed);
  assert.equal(f.events.filter(e => e.kind === 'request').length, 3);

  const old = await f.request('Phone 0');
  await connectMirroring360({ port: f.port, name: 'Phone 0 again', deviceId: '0xBC:ED:D8:40:B2:20' });
  await f.request('Phone 0 again');
  await within(phones[0]!.closed);
  assert.deepEqual(f.kinds(), ['request', 'request', 'request', 'request-gone', 'request']);
  assert.deepEqual(f.events.find(e => e.kind === 'request-gone'), { kind: 'request-gone', connId: old.connId });
});

test('accepting a live phone again ends the old one first', async t => {
  const f = await fixture(t);
  const old = await live(t, f, { name: 'Old' });
  const next = await live(t, f, { name: 'New' });
  await within(old.phone.closed);
  assert.notEqual(next.slot, old.slot);
  assert.deepEqual(f.kinds(), ['request', 'connected', 'request', 'stopped', 'slot-gone', 'connected']);
});

for (const by of ['device', 'slot'] as const) {
  test(`disconnecting by ${by} ends the phone once`, async t => {
    const f = await fixture(t);
    const a = await live(t, f, { name: 'Ann' });
    assert.equal(f.m.disconnect(by === 'slot' ? a.slot : a.id), true);
    await within(a.phone.closed);
    await delay(200);
    assert.deepEqual(f.kinds(), ['request', 'connected', 'stopped', 'slot-gone']);
    assert.equal(f.m.disconnect(a.id), false);
    assert.equal(f.m.disconnect(a.slot), false);
  });
}

test('closing ends everything and resolves', async t => {
  const f = await fixture(t);
  const a = await live(t, f, { name: 'Ann' });
  const waiting = await connectMirroring360({ port: f.port, name: 'Bob', deviceId: '0xBC:ED:D8:40:B2:30' });
  await f.request('Bob');
  await f.m.close();
  await within(Promise.all([a.phone.closed, waiting.closed]));
  assert.deepEqual(f.kinds(), ['request', 'connected', 'request', 'stopped', 'slot-gone', 'request-gone']);
});

test('packetize: parameter sets, fragments, marker and numbers', () => {
  const stream = { ssrc: 7, sequence: 65534 };
  const sei = nal(6, 50);
  const first = nal(5, 2500);
  const second = nal(5, 100);
  const exact = nal(1, 1200);
  const over = nal(1, 1201);
  const packets = packetize([sei, first, second, exact, over], [sps, pps], 123456, stream).map(p => RtpPacket.deSerialize(p));
  assert.deepEqual(pictures(packets), [[sps, pps, sei, first, second, exact, over]]);
  assert.ok(packets.every(p => p.payload.length <= 1200 && p.header.timestamp === 123456 && p.header.ssrc === 7 && p.header.payloadType === 96));
  assert.deepEqual(packets.map(p => p.header.marker), packets.map((_, i) => i === packets.length - 1));
  assert.deepEqual(packets.map(p => p.header.sequenceNumber), packets.map((_, i) => (65534 + i) & 65535));
  assert.equal(stream.sequence, (65534 + packets.length) & 65535);
  assert.equal(packets.filter(p => (p.payload[0]! & 31) === 28).length, 3 + 2);

  const plain = packetize([nal(1, 10)], [sps, pps], 1, stream).map(p => RtpPacket.deSerialize(p));
  assert.equal(plain.length, 1);
  assert.equal(plain[0]!.header.marker, true);
});

test('sound is passed on only after Accept and only from the address of that phone', async t => {
  const f = await fixture(t);
  const phone = await connectMirroring360({ port: f.port, name: 'Ann' });
  t.after(() => phone.stop());
  const request = await f.request('Ann');
  f.m.sound('127.0.0.1', 6001);
  const mine = await udp(t);
  const other = await udp(t, '127.0.0.2');
  await sendTo(mine, f.soundPort, rtp(1));
  await delay(100);
  assert.equal(f.sounds().length, 0);

  f.m.accept(request.connId);
  await within(phone.answered, 15000);
  const connected = f.events.find((e): e is Extract<Event, { kind: 'connected' }> => e.kind === 'connected')!;
  assert.equal(connected.audio, true);
  await sendTo(other, f.soundPort, rtp(2));
  await sendTo(mine, f.soundPort, rtp(2));
  await until(() => f.sounds().length === 1);
  await delay(100);
  const [event] = f.sounds();
  assert.equal(f.sounds().length, 1);
  assert.equal(event!.slot, connected.slot);
  assert.deepEqual([...event!.data], [2, 0, 7, 7]);
  assert.equal(Buffer.isBuffer(event!.data), false);
  assert.equal(event!.data.buffer.byteLength, 4);
});

test('packets that are not sound are dropped; old and doubled ones too, across the 16-bit wrap', async t => {
  const f = await fixture(t);
  const { slot } = await live(t, f, { name: 'Ann' });
  f.m.sound('127.0.0.1', 6001);
  const mine = await udp(t);
  const send = (data: Buffer) => sendTo(mine, f.soundPort, data);
  await send(rtp(9, undefined, 96, 1));
  await send(rtp(9, undefined, 97));
  await send(rtp(9, Buffer.alloc(0)));
  await send(rtp(9, Buffer.alloc(2037)));
  for (const sequence of [65534, 65535, 0, 1, 1, 65535, 0, 2]) await send(rtp(sequence));
  await until(() => f.sounds().length === 5);
  await delay(100);
  assert.deepEqual(f.sounds().map(e => e.data[0]! | e.data[1]! << 8), [65534, 65535, 0, 1, 2]);
  assert.ok(f.sounds().every(e => e.slot === slot));

  f.m.sound('127.0.0.1', 6001);
  await send(rtp(1));
  await until(() => f.sounds().length === 6);
});

test('the page learns about sound: in the first connected, or in place later', async t => {
  const f = await fixture(t);
  const first = await live(t, f, { name: 'Ann' });
  const connected = () => f.events.filter(e => e.kind === 'connected');
  assert.equal((connected()[0] as { audio: boolean }).audio, false);
  f.m.sound('::ffff:127.0.0.1', 6001);
  assert.deepEqual(connected()[1], { kind: 'connected', deviceId: first.id, name: 'Ann', audio: true });
  f.m.sound('127.0.0.1', 6001);
  assert.equal(connected().length, 2);
});

test('timing requests go to the phone every time until its phone ends', async t => {
  const f = await fixture(t, { timings: { timingMs: 50 } });
  const { phone } = await live(t, f, { name: 'Ann' });
  const listener = await udp(t);
  const requests: { data: Buffer; port: number }[] = [];
  listener.on('message', (data, from) => requests.push({ data, port: from.port }));
  f.m.sound('127.0.0.1', listener.address().port);
  await until(() => requests.length >= 3);
  const { data, port } = requests[0]!;
  assert.equal(port, f.soundPort + 2);
  assert.equal(data.length, 32);
  assert.equal(data.readUInt32BE(0), 0x80d20007);
  assert.ok(data.subarray(4, 24).every(byte => byte === 0));
  assert.ok(Math.abs(data.readUInt32BE(24) - 2208988800 - Date.now() / 1000) < 5);

  phone.socket.destroy();
  await until(() => f.events.some(e => e.kind === 'stopped'));
  await delay(100);
  const count = requests.length;
  await delay(250);
  assert.equal(requests.length, count);
});

test('timing requests stop when no phone comes before the time for Accept is over', async t => {
  const f = await fixture(t, { timings: { timingMs: 50, waitMs: 200 } });
  const listener = await udp(t);
  let count = 0;
  listener.on('message', () => count++);
  f.m.sound('127.0.0.1', listener.address().port);
  await until(() => count >= 2);
  await delay(350);
  const seen = count;
  await delay(250);
  assert.equal(count, seen);
});

test('without free ports the picture still works and there is no sound', async t => {
  const base = await freeSoundPort();
  const blockers = await Promise.all([2, 12, 22].map(n => bindUdp('0.0.0.0', base + n)));
  const f = await fixture(t, { soundPort: base });
  assert.equal(f.m.soundPort, undefined);
  await live(t, f, { name: 'Ann' });
  f.m.sound('127.0.0.1', 6001);
  assert.equal(f.events.filter(e => e.kind === 'connected').length, 1);
  for (const blocker of blockers) blocker.close();
  await udp(t, '0.0.0.0', base);
});

test('with the first ports taken the sound goes to the next block of ten', async t => {
  const base = await freeSoundPort();
  const blocker = await bindUdp('0.0.0.0', base + 2);
  t.after(() => blocker.close());
  const f = await fixture(t, { soundPort: base });
  assert.equal(f.m.soundPort, base + 10);
  const { slot } = await live(t, f, { name: 'Ann' });
  f.m.sound('127.0.0.1', 6001);
  const mine = await udp(t);
  await sendTo(mine, base + 10, rtp(1));
  await until(() => f.sounds().length === 1);
  assert.equal(f.sounds()[0]!.slot, slot);
  await udp(t, '0.0.0.0', base);
  await udp(t, '0.0.0.0', base + 1);
});

test('onPicture comes once, after the first settings packet and not before', async t => {
  const f = await fixture(t);
  const phone = await connectMirroring360({ port: f.port, name: 'Ann' });
  t.after(() => phone.stop());
  const request = await f.request('Ann');
  await delay(100);
  assert.deepEqual(f.pictured, []);
  f.m.accept(request.connId);
  await within(phone.answered, 15000);
  phone.socket.write(post());
  await delay(100);
  assert.deepEqual(f.pictured, []);
  phone.socket.write(Buffer.concat([settings, picture(nal(5, 300)), settings]));
  await until(() => f.pictured.length === 1);
  phone.socket.write(settings);
  await delay(150);
  assert.deepEqual(f.pictured, ['127.0.0.1']);
});

test('soundWait before the picture calls nothing by itself, and the settings packet then calls onPicture once', async t => {
  const f = await fixture(t, { timings: { soundWaitMs: 50 } });
  const a = await live(t, f, { name: 'Ann' });
  f.m.soundWait('127.0.0.1');
  await delay(200);
  assert.deepEqual(f.pictured, []);
  a.phone.socket.write(Buffer.concat([settings, settings]));
  await until(() => f.pictured.length === 1);
  await delay(100);
  assert.deepEqual(f.pictured, ['127.0.0.1']);
});

test('soundWait while the picture runs calls onPicture after soundWaitMs', async t => {
  const f = await fixture(t, { timings: { soundWaitMs: 200 } });
  const a = await live(t, f, { name: 'Ann' });
  a.phone.socket.write(settings);
  await until(() => f.pictured.length === 1);
  f.m.soundWait('::ffff:127.0.0.1');
  await delay(80);
  assert.equal(f.pictured.length, 1);
  await until(() => f.pictured.length === 2);
  assert.deepEqual(f.pictured, ['127.0.0.1', '127.0.0.1']);
});

test('soundWait waits for the newer connection of the same address when an old one is still live', async t => {
  const f = await fixture(t, { timings: { soundWaitMs: 100 } });
  const old = await live(t, f, { name: 'Old' });
  old.phone.socket.write(settings);
  await until(() => f.pictured.length === 1);
  const newer = await connectMirroring360({ port: f.port, name: 'New' });
  t.after(() => newer.stop());
  const request = await f.request('New');
  f.m.soundWait('127.0.0.1');
  await delay(300);
  assert.equal(f.pictured.length, 1);
  f.m.accept(request.connId);
  await within(newer.answered, 15000);
  newer.socket.write(Buffer.concat([post(), settings]));
  await until(() => f.pictured.length === 2);
  await delay(100);
  assert.equal(f.pictured.length, 2);
});

test('no onPicture comes after close', async t => {
  const f = await fixture(t, { timings: { soundWaitMs: 150 } });
  const a = await live(t, f, { name: 'Ann' });
  a.phone.socket.write(settings);
  await until(() => f.pictured.length === 1);
  f.m.soundWait('127.0.0.1');
  await f.m.close();
  f.m.soundWait('127.0.0.1');
  await delay(300);
  assert.equal(f.pictured.length, 1);
});
