import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import type { Socket as Udp } from 'node:dgram';
import { connect, createServer } from 'node:net';
import type { Socket } from 'node:net';
import { RtpHeader, RtpPacket } from 'werift';
import { cleanName } from '../shared/protocol.ts';
import type { ComputerMessage } from '../shared/protocol.ts';
import { deviceId } from './airplay.ts';
import type { AirplayEvent } from './airplay.ts';
import { openBridge } from './bridge.ts';
import type { Bridge } from './bridge.ts';
import type { ServerEvent } from './server.ts';

export type Mirroring360 = {
  accept(connId: string): void;
  decline(connId: string): void;
  send(slot: string, m: ComputerMessage): void;
  disconnect(id: string): boolean;
  // Where the phones' sound goes, when the three UDP ports from there were free.
  soundPort: number | undefined;
  sound(address: string, timingPort: number): void;
  // UxPlay holds this phone's sound until its picture runs.
  soundWait(address: string): void;
  close(): Promise<void>;
};

export type SoundEvent = { kind: 'sound'; slot: string; data: Uint8Array };

type Sound = { timingPort: number; last?: number; seen: boolean; tick: ReturnType<typeof setInterval>; wait: ReturnType<typeof setTimeout> };

type Phone = {
  socket: Socket;
  connId: string; deviceId: string; name: string; slot: string; address: string; audio: boolean;
  state: 'head' | 'waiting' | 'accepted' | 'live' | 'ended';
  stage: 'get' | 'wait' | 'post' | 'body' | 'packet' | 'payload';
  // Received bytes stay in pieces until a whole part is there, so big pictures are joined once.
  chunks: Buffer[]; size: number;
  need: number; type: number;
  timer?: ReturnType<typeof setTimeout>; hold?: ReturnType<typeof setInterval>;
  opening?: Promise<Bridge>; bridge?: Bridge; picture?: Socket;
  messages: ComputerMessage[];
  config?: { size: number; sets: Buffer[] };
  rtp: { ssrc: number; sequence: number };
  origin: number; time: number;
};

const MAX_HEAD = 16 * 1024, MAX_BODY = 64 * 1024, MAX_PAYLOAD = 8 * 1024 * 1024;
const UNIT = 1200;
const DEVICE = /^0x([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
const plist = '<?xml version="1.0" encoding="UTF-8"?>\n'
  + '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
  + '<plist version="1.0"><dict>'
  + '<key>height</key><integer>1600</integer><key>overscanned</key><false/>'
  + '<key>refreshRate</key><real>0.016666666666666666</real><key>version</key><string>150.33</string>'
  + '<key>width</key><integer>1600</integer></dict></plist>\n';
// The phone gives up after 15 s of silence. While someone decides, it gets the answer's first lines and then one more now and then.
const answerStart = 'HTTP/1.1 200 OK\r\nServer: AirTunes/150.33\r\n';
const answerMore = 'X-Wait: 1\r\n';
const answerEnd = `Content-Type: text/x-apple-plist+xml\r\nContent-Length: ${Buffer.byteLength(plist)}\r\n\r\n${plist}`;

// RFC 6184, packetization-mode 1. A full picture gets the parameter sets first, once, even when it has several slices.
export function packetize(nals: Buffer[], sets: Buffer[], timestamp: number, stream: { ssrc: number; sequence: number }): Buffer[] {
  const payloads = nals.some(nal => (nal[0]! & 31) === 5) ? [...sets] : [];
  for (const nal of nals) {
    if (nal.length <= UNIT) payloads.push(nal);
    else for (let at = 1; at < nal.length; at += UNIT - 2) {
      const end = Math.min(nal.length, at + UNIT - 2);
      const header = Buffer.from([(nal[0]! & 0xe0) | 28, (at === 1 ? 0x80 : 0) | (end === nal.length ? 0x40 : 0) | (nal[0]! & 31)]);
      payloads.push(Buffer.concat([header, nal.subarray(at, end)]));
    }
  }
  return payloads.map((payload, i) => {
    const header = new RtpHeader({
      payloadType: 96, sequenceNumber: stream.sequence, timestamp: timestamp >>> 0, ssrc: stream.ssrc, marker: i === payloads.length - 1,
    });
    stream.sequence = (stream.sequence + 1) & 65535;
    return new RtpPacket(header, payload).serialize();
  });
}

function bindUdp(port: number) {
  return new Promise<Udp>((resolve, reject) => {
    const socket = createSocket('udp4');
    socket.once('error', error => {
      try { socket.close(); } catch { /* never opened */ }
      reject(error);
    });
    socket.bind(port, () => {
      socket.removeAllListeners('error');
      socket.on('error', () => {});
      resolve(socket);
    });
  });
}

const plain = (address: string) => address.replace(/^::ffff:/, '');

function configuration(b: Buffer) {
  let at = 6;
  const read = (count: number, type: number) => {
    const list: Buffer[] = [];
    while (count-- > 0) {
      const length = b.readUInt16BE(at);
      const nal = b.subarray(at + 2, at + 2 + length);
      if (!length || nal.length !== length || (nal[0]! & 31) !== type) throw new Error('bad settings');
      list.push(nal);
      at += 2 + length;
    }
    return list;
  };
  const sps = read(b.readUInt8(5) & 31, 7);
  const pps = read(b.readUInt8(at++), 8);
  if (!sps.length || !pps.length) throw new Error('bad settings');
  return { size: (b.readUInt8(4) & 3) + 1, sets: [...sps, ...pps] };
}

function split(b: Buffer, size: number) {
  const nals: Buffer[] = [];
  for (let at = 0; at < b.length;) {
    const length = b.readUIntBE(at, size);
    const nal = b.subarray(at + size, at + size + length);
    if (!length || nal.length !== length || nal[0]! > 0x7f || !(nal[0]! & 31) || (nal[0]! & 31) > 23) throw new Error('bad picture');
    nals.push(nal);
    at += size + length;
  }
  return nals;
}

function take(p: Phone, n: number): Buffer | undefined {
  if (p.size < n) return;
  const all = p.chunks.length === 1 ? p.chunks[0]! : Buffer.concat(p.chunks, p.size);
  p.chunks = all.length > n ? [all.subarray(n)] : [];
  p.size -= n;
  return all.subarray(0, n);
}

function readHead(p: Phone) {
  if (p.chunks.length > 1) p.chunks = [Buffer.concat(p.chunks)];
  const end = p.chunks[0]?.indexOf('\r\n\r\n') ?? -1;
  if (end < 0 ? p.size > MAX_HEAD : end > MAX_HEAD) throw new Error('head too large');
  if (end < 0) return;
  const [line, ...rest] = take(p, end + 4)!.toString('utf8').slice(0, -4).split('\r\n');
  const headers = new Map<string, string>();
  for (const text of rest) {
    const m = /^([\w-]+):[ \t]*(.*?)[ \t]*$/.exec(text);
    if (!m) throw new Error('bad header');
    headers.set(m[1]!.toLowerCase(), m[2]!);
  }
  return { line, headers };
}

export async function startMirroring360(o: {
  port: number;
  soundPort?: number;
  onEvent(e: ServerEvent | AirplayEvent | SoundEvent): void;
  onPicture?(address: string): void;
  timings?: { soundWaitMs?: number; firstMs?: number; streamMs?: number; waitMs?: number; holdMs?: number; idleMs?: number; timingMs?: number };
}): Promise<Mirroring360> {
  const firstMs = o.timings?.firstMs ?? 5000;
  const streamMs = o.timings?.streamMs ?? 10000;
  const waitMs = o.timings?.waitMs ?? 120000;
  const holdMs = o.timings?.holdMs ?? 5000;
  const idleMs = o.timings?.idleMs ?? 10000;
  const timingMs = o.timings?.timingMs ?? 2000;
  const soundWaitMs = o.timings?.soundWaitMs ?? 1000;
  const waits = new Set<ReturnType<typeof setTimeout>>();
  const phones = new Set<Phone>();
  const sounds = new Map<string, Sound>();
  const closes = new Set<Promise<void>>();
  let closing: Promise<void> | undefined;

  let udp: Udp[] = [];
  let soundPort: number | undefined;
  if (o.soundPort !== undefined) {
    // The next blocks of ten have the same free places.
    for (const base of [o.soundPort, o.soundPort + 10, o.soundPort + 20]) {
      const opened = await Promise.allSettled([0, 1, 2].map(n => bindUdp(base + n)));
      const got = opened.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
      if (got.length === 3) { udp = got; soundPort = base; break; }
      await Promise.all(got.map(socket => new Promise<void>(resolve => socket.close(() => resolve()))));
    }
    if (!udp.length) console.error('Mirroring360 sound is off: its ports are in use');
  }

  function drop(address: string) {
    const sound = sounds.get(address);
    if (!sound) return;
    clearInterval(sound.tick);
    clearTimeout(sound.wait);
    sounds.delete(address);
  }

  function end(p: Phone, silent = false) {
    if (p.state === 'ended') return;
    const was = p.state;
    p.state = 'ended';
    clearTimeout(p.timer);
    clearInterval(p.hold);
    phones.delete(p);
    if (sounds.get(p.address)?.seen && ![...phones].some(other => other.address === p.address)) drop(p.address);
    p.socket.destroy();
    p.picture?.destroy();
    if (was === 'waiting' && !silent) o.onEvent({ kind: 'request-gone', connId: p.connId });
    if (was === 'live') o.onEvent({ kind: 'stopped', deviceId: p.deviceId });
    if (was === 'live' || was === 'accepted') o.onEvent({ kind: 'slot-gone', slot: p.slot });
    if (p.opening) {
      const done = p.opening.then(bridge => bridge.close()).catch(() => {});
      closes.add(done);
      void done.then(() => closes.delete(done));
    }
  }

  function request(p: Phone, head: NonNullable<ReturnType<typeof readHead>>) {
    const id = head.headers.get('x-apple-device-id') ?? '';
    // The checks also keep web pages out: a browser can't send these headers.
    if (head.line !== 'GET /stream.xml HTTP/1.1' || !head.headers.get('user-agent')?.startsWith('Mirroring360/')
      || !DEVICE.test(id) || (head.headers.get('content-length') ?? '0') !== '0') throw new Error('not Mirroring360');
    p.deviceId = deviceId(`mirroring360/${id}`);
    p.name = cleanName(head.headers.get('x-apple-client-name') ?? '') || 'Phone';
    for (const old of phones) if (old !== p && old.state === 'waiting' && old.deviceId === p.deviceId) end(old);
    if ([...phones].filter(other => other.state === 'waiting').length >= 3) throw new Error('too many waiting');
    const sound = sounds.get(p.address);
    if (sound) sound.seen = true;
    p.state = 'waiting';
    p.stage = 'wait';
    clearTimeout(p.timer);
    p.timer = setTimeout(() => end(p), waitMs);
    p.socket.write(answerStart);
    p.hold = setInterval(() => p.socket.write(answerMore), holdMs);
    o.onEvent({ kind: 'request', connId: p.connId, name: p.name });
  }

  function receive(p: Phone, data: Buffer) {
    if (p.type === 1) {
      const first = !p.config;
      p.config = configuration(data);
      // Mirroring360 never starts its picture when its sound is accepted first, so UxPlay waits for this.
      if (first) o.onPicture?.(p.address);
    }
    else if (p.type === 0) {
      if (!p.config) throw new Error('picture before settings');
      const nals = split(data, p.config.size);
      p.time = Math.max(p.time + 1, p.origin + Math.round(performance.now() * 90));
      const packets = packetize(nals, p.config.sets, p.time, p.rtp);
      // The bridge reads packets with a 2-byte length in front.
      p.picture!.write(Buffer.concat(packets.flatMap(packet => [Buffer.from([packet.length >> 8, packet.length & 255]), packet])));
    }
  }

  function parse(p: Phone) {
    while (p.state !== 'ended') {
      switch (p.stage) {
        case 'get': {
          const head = readHead(p);
          if (!head) return;
          request(p, head);
          break;
        }
        case 'wait':
          if (p.size > MAX_HEAD) throw new Error('data before the answer');
          return;
        case 'post': {
          const head = readHead(p);
          if (!head) return;
          const length = head.headers.get('content-length') ?? '';
          if (head.line !== 'POST /stream HTTP/1.1' || !/^\d{1,5}$/.test(length) || Number(length) > MAX_BODY) throw new Error('bad POST');
          p.need = Number(length);
          p.stage = 'body';
          break;
        }
        case 'body':
          if (!take(p, p.need)) return;
          clearTimeout(p.timer);
          p.timer = setTimeout(() => end(p), idleMs);
          p.stage = 'packet';
          break;
        case 'packet': {
          const header = take(p, 128);
          if (!header) return;
          p.need = header.readUInt32LE(0);
          p.type = header.readUInt16LE(4);
          if (p.need > MAX_PAYLOAD) throw new Error('payload too large');
          p.stage = 'payload';
          break;
        }
        case 'payload': {
          const data = take(p, p.need);
          if (!data) return;
          p.stage = 'packet';
          receive(p, data);
          break;
        }
      }
    }
  }

  function feed(p: Phone) {
    try { parse(p); } catch { end(p); }
  }

  function link(p: Phone) {
    if (p.state !== 'accepted' || !p.bridge) return;
    const picture = connect(p.bridge.picturePort, '127.0.0.1');
    p.picture = picture;
    picture.on('error', () => {});
    picture.once('close', () => end(p));
    picture.once('connect', () => {
      if (p.state !== 'accepted') return;
      p.state = 'live';
      p.audio = sounds.has(p.address);
      // The only full picture comes right after the answer, so the page must know the phone by then.
      o.onEvent({ kind: 'connected', deviceId: p.deviceId, name: p.name, audio: p.audio, slot: p.slot });
      p.stage = 'post';
      p.timer = setTimeout(() => end(p), streamMs);
      clearInterval(p.hold);
      p.socket.write(answerEnd);
      feed(p);
    });
  }

  const server = createServer(socket => {
    const p: Phone = {
      socket, connId: randomUUID(), deviceId: '', name: '', slot: '', address: plain(socket.remoteAddress ?? ''), audio: false, state: 'head', stage: 'get',
      chunks: [], size: 0, need: 0, type: 0, messages: [],
      rtp: { ssrc: randomBytes(4).readUInt32BE(0), sequence: randomInt(65536) }, origin: randomBytes(4).readUInt32BE(0), time: 0,
    };
    phones.add(p);
    p.timer = setTimeout(() => end(p), firstMs);
    socket.setNoDelay(true);
    socket.on('error', () => {});
    socket.on('close', () => end(p));
    socket.on('data', (chunk: Buffer) => {
      if (p.state === 'ended') return;
      p.chunks.push(chunk);
      p.size += chunk.length;
      if (p.stage === 'packet' || p.stage === 'payload') p.timer?.refresh();
      feed(p);
    });
  });
  server.maxConnections = 20;
  const [rtp, , timing] = udp;
  rtp?.on('message', (b, from) => {
    const address = plain(from.address);
    const sound = sounds.get(address);
    const p = [...phones].find(phone => phone.address === address && phone.state === 'live');
    if (!sound || !p || b.length < 13 || b.length > 2048 || b[0]! >> 6 !== 2 || (b[1]! & 127) !== 96) return;
    const sequence = b.readUInt16BE(2);
    const ahead = (sequence - (sound.last ?? sequence - 1)) & 65535;
    if (ahead === 0 || ahead > 32767) return;
    sound.last = sequence;
    o.onEvent({ kind: 'sound', slot: p.slot, data: new Uint8Array(b.subarray(12)) });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, () => {
      server.removeListener('error', reject);
      server.on('error', error => console.error('Mirroring360 server failed', error));
      resolve();
    });
  });

  return {
    soundPort,
    sound(address, timingPort) {
      if (!timing || closing) return;
      address = plain(address);
      drop(address);
      const ask = () => {
        const b = Buffer.alloc(32);
        b.writeUInt32BE(0x80d20007, 0);
        const now = Date.now();
        b.writeUInt32BE(Math.floor(now / 1000) + 2208988800, 24);
        b.writeUInt32BE(Math.floor(now % 1000 * 4294967.296), 28);
        timing.send(b, timingPort, address, () => {});
      };
      const sound: Sound = {
        timingPort, seen: [...phones].some(p => p.address === address),
        tick: setInterval(ask, timingMs),
        // Without a phone the sound has no owner once the time for Accept is over.
        wait: setTimeout(() => { if (!sound.seen) drop(address); }, waitMs),
      };
      sounds.set(address, sound);
      ask();
      for (const p of phones) {
        if (p.address !== address || p.state !== 'live' || p.audio) continue;
        p.audio = true;
        o.onEvent({ kind: 'connected', deviceId: p.deviceId, name: p.name, audio: true });
      }
    },
    soundWait(address) {
      if (closing) return;
      address = plain(address);
      // An old, dead connection of the same phone may still be in the set, so only the newest one counts.
      const timer = setTimeout(() => {
        waits.delete(timer);
        const p = [...phones].filter(phone => phone.address === address).at(-1);
        if (p?.state === 'live' && p.config) o.onPicture?.(address);
      }, soundWaitMs);
      waits.add(timer);
    },
    accept(connId) {
      const p = [...phones].find(phone => phone.connId === connId && phone.state === 'waiting');
      if (!p) return;
      for (const old of phones) {
        if (old !== p && old.deviceId === p.deviceId && (old.state === 'accepted' || old.state === 'live')) end(old);
      }
      clearTimeout(p.timer);
      p.state = 'accepted';
      p.slot = randomUUID();
      p.opening = openBridge({
        onSignal: message => { if (p.state !== 'ended') o.onEvent({ kind: 'slot-signal', slot: p.slot, message }); },
        onPictureEnd: () => end(p),
        onLinked: () => link(p),
        onLinkLost: () => end(p),
      });
      p.opening.then(bridge => {
        p.bridge = bridge;
        if (p.state !== 'ended') for (const m of p.messages.splice(0)) bridge.handle(m);
      }, error => {
        console.error('Mirroring360 bridge failed', error);
        end(p);
      });
    },
    decline(connId) {
      const p = [...phones].find(phone => phone.connId === connId && phone.state === 'waiting');
      if (p) end(p, true);
    },
    send(slot, m) {
      const p = [...phones].find(phone => phone.slot === slot && (phone.state === 'accepted' || phone.state === 'live'));
      if (p?.bridge) p.bridge.handle(m);
      else p?.messages.push(m);
    },
    disconnect(id) {
      const p = [...phones].find(phone => (phone.state === 'accepted' || phone.state === 'live') && (phone.slot === id || phone.deviceId === id));
      if (!p) return false;
      end(p);
      return true;
    },
    close() {
      closing ??= (async () => {
        for (const timer of waits) clearTimeout(timer);
        waits.clear();
        for (const p of [...phones]) end(p);
        for (const address of [...sounds.keys()]) drop(address);
        await Promise.all([
          new Promise<void>(resolve => server.close(() => resolve())),
          ...udp.map(socket => new Promise<void>(resolve => socket.close(() => resolve()))),
          ...closes,
        ]);
      })();
      return closing;
    },
  };
}
