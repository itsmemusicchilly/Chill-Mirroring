import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import type { Socket } from 'node:net';

export type FakeMirroring360 = {
  name: string;
  deviceId: string;
  socket: Socket;
  // Resolves with the computer's answer to the request, which only comes after Accept.
  answered: Promise<string>;
  closed: Promise<void>;
  stop(): void;
};

type Options = { port: number; name?: string; deviceId?: string; userAgent?: string; file?: string;
  // Frames sent in a loop as RTP over UDP, 92 a second, from the start.
  sound?: { port: number; frames: Buffer[] };
};

const START = Buffer.from([0, 0, 1]);
const AUD = Buffer.from([0, 0, 1, 9]);

export function packet(type: number, payload: Buffer = Buffer.alloc(0), length = payload.length) {
  const header = Buffer.alloc(128);
  header.writeUInt32LE(length, 0);
  header.writeUInt16LE(type, 4);
  return Buffer.concat([header, payload]);
}

const u16 = (n: number) => Buffer.from([n >> 8, n & 255]);
export const u32 = (n: number) => Buffer.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

export function avcc(sps: Buffer[], pps: Buffer[], size = 4) {
  return Buffer.concat([
    Buffer.from([1, sps[0]![1]!, sps[0]![2]!, sps[0]![3]!, 0xfc | (size - 1), 0xe0 | sps.length]),
    ...sps.flatMap(nal => [u16(nal.length), nal]),
    Buffer.from([pps.length]),
    ...pps.flatMap(nal => [u16(nal.length), nal]),
  ]);
}

export function post(length = 273) {
  return Buffer.concat([
    Buffer.from(`POST /stream HTTP/1.1\r\nUser-Agent: Mirroring360/1.1.9.2\r\nContent-Type: application/x-apple-binary-plist\r\nContent-Length: ${length}\r\n\r\n`),
    Buffer.from('bplist00'), randomBytes(length - 8),
  ]);
}

// Only the request: what follows comes from the caller, or from startFakeMirroring360.
export async function connectMirroring360(o: Options): Promise<FakeMirroring360> {
  const name = o.name ?? 'Test phone';
  const deviceId = o.deviceId ?? '0xBC:ED:D8:40:B2:7D';
  const socket = connect(o.port, '127.0.0.1');
  socket.on('error', () => {});
  const closed = new Promise<void>(resolve => socket.once('close', () => resolve()));
  await once(socket, 'connect');
  // The real app gives up after 15 s without a byte.
  socket.setTimeout(15000, () => socket.destroy());
  let received = Buffer.alloc(0);
  const answered = new Promise<string>((resolve, reject) => {
    const read = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      const end = received.indexOf('\r\n\r\n');
      if (end < 0) return;
      const length = Number(/content-length: (\d+)/i.exec(received.subarray(0, end).toString())?.[1]);
      if (received.length < end + 4 + length) return;
      socket.off('data', read);
      socket.setTimeout(0);
      resolve(received.toString());
    };
    socket.on('data', read);
    socket.once('close', () => reject(new Error('closed before the answer')));
  });
  answered.catch(() => {});
  socket.write(`GET /stream.xml HTTP/1.1\r\nUser-Agent: ${o.userAgent ?? 'Mirroring360/1.1.9.2'}\r\nX-Apple-Device-ID: ${deviceId}\r\n`
    + `X-Apple-Client-Name: ${name}\r\nX-Apple-ProtocolVersion: 1\r\nrmodel: PC1,1\r\nContent-Length: 0\r\n\r\n`);
  return { name, deviceId, socket, answered, closed, stop: () => socket.destroy() };
}

function playSound(o: { port: number; frames: Buffer[] }) {
  const udp = createSocket('udp4');
  udp.on('error', () => {});
  const start = performance.now();
  let sent = 0;
  const timer = setInterval(() => {
    for (const due = Math.floor((performance.now() - start) * 92 / 1000) + 1; sent < due; sent++) {
      const header = Buffer.alloc(12);
      header.writeUInt8(0x80, 0);
      header.writeUInt8(sent === 0 ? 0xe0 : 96, 1);
      header.writeUInt16BE(sent & 65535, 2);
      header.writeUInt32BE(sent * 480 >>> 0, 4);
      udp.send(Buffer.concat([header, o.frames[sent % o.frames.length]!]), o.port, '127.0.0.1');
    }
  }, 10);
  return () => {
    clearInterval(timer);
    // stop() runs again when the socket closes.
    try { udp.close(); } catch { /* already closed */ }
  };
}

// The whole phone: after the answer it sends the stream request, then real H.264 from GStreamer.
export async function startFakeMirroring360(o: Options): Promise<FakeMirroring360> {
  const phone = await connectMirroring360(o);
  const { socket } = phone;
  const stopSound = o.sound && playSound(o.sound);
  let gst: ChildProcess | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let playing: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(keepAlive);
    clearInterval(playing);
    stopSound?.();
    gst?.kill('SIGKILL');
    socket.destroy();
  };
  socket.once('close', stop);
  const send = (data: Buffer) => { if (!socket.destroyed) socket.write(data); };

  void phone.answered.then(() => {
    if (socket.destroyed) return;
    send(post());
    keepAlive = setInterval(() => send(packet(2)), 1000);
    let sps: Buffer[] = [];
    let pps: Buffer[] = [];
    let fresh = false;
    let unit: Buffer[] = [];
    let pending = Buffer.alloc(0);
    const flush = () => {
      const nals = unit;
      unit = [];
      if (!nals.some(nal => [1, 5].includes(nal[0]! & 31))) return;
      if (fresh && sps.length && pps.length) {
        send(packet(1, avcc(sps, pps)));
        fresh = false;
      }
      send(packet(0, Buffer.concat(nals.flatMap(nal => [u32(nal.length), nal]))));
    };
    const feed = (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        const first = pending.indexOf(START);
        const second = first < 0 ? -1 : pending.indexOf(START, first + 3);
        if (second < 0) return;
        let nal = pending.subarray(first + 3, second);
        pending = pending.subarray(second);
        // A 4-byte start code leaves a zero at the end of the unit before it.
        while (nal.length && nal[nal.length - 1] === 0) nal = nal.subarray(0, -1);
        if (!nal.length) continue;
        const type = nal[0]! & 31;
        if (type === 7) { sps = [nal]; fresh = true; }
        else if (type === 8) { pps = [nal]; fresh = true; }
        else if (type === 9) flush();
        else unit.push(nal);
      }
    };

    if (o.file) {
      // One picture per tick, cut at the access unit delimiters.
      const bytes = readFileSync(o.file);
      const pictures: Buffer[] = [];
      let from = 0;
      for (let at = bytes.indexOf(AUD, 2); at >= 0; at = bytes.indexOf(AUD, at + 1)) {
        pictures.push(bytes.subarray(from, at));
        from = at;
      }
      pictures.push(bytes.subarray(from));
      playing = setInterval(() => {
        const next = pictures.shift();
        if (next) feed(next);
        else clearInterval(playing);
      }, 1000 / 30);
      return;
    }
    gst = spawn('gst-launch-1.0', ['-q', 'videotestsrc', 'is-live=true', 'pattern=ball', '!',
      'video/x-raw,width=360,height=640,framerate=30/1', '!',
      'x264enc', 'aud=true', 'tune=zerolatency', 'speed-preset=ultrafast', 'key-int-max=100000', '!',
      'video/x-h264,profile=constrained-baseline,stream-format=byte-stream,alignment=au', '!',
      'fdsink', 'fd=1', 'sync=false'], { stdio: ['ignore', 'pipe', 'inherit'] });
    gst.on('error', console.error);
    gst.stdout!.on('data', feed);
  }, () => {});

  return { ...phone, stop };
}
