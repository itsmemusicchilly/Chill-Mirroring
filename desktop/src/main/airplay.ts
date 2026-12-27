import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { cleanName } from '../shared/protocol.ts';
import type { ComputerMessage, PhoneMessage } from '../shared/protocol.ts';
import { openBridge } from './bridge.ts';
import type { Bridge } from './bridge.ts';

export type AirplayEvent =
  | { kind: 'airplay'; name: string }
  | { kind: 'airplay'; problem: string }
  | { kind: 'slot-signal'; slot: string; message: Extract<PhoneMessage, { type: 'offer' | 'ice' }> }
  | { kind: 'slot-gone'; slot: string }
  | { kind: 'code'; slot: string; code: string }
  | { kind: 'code-gone'; slot: string }
  | { kind: 'connected'; deviceId: string; name: string; audio: true; slot: string }
  | { kind: 'stopped'; deviceId: string };

export type Airplay = {
  send(slot: string, m: ComputerMessage): void;
  disconnect(id: string): boolean;
  forget(): Promise<void>;
  close(): Promise<void>;
};

type Copy = {
  n: number; slot: string; name: string;
  state: 'starting' | 'spare' | 'live' | 'ended';
  bridge?: Bridge; child?: ChildProcess;
  wake?: () => void;
  messages: ComputerMessage[];
  phone?: { deviceId: string; name: string };
  code?: string; codeTimer?: ReturnType<typeof setTimeout>;
  killTimer?: ReturnType<typeof setTimeout>;
  pictureEnded?: boolean;
  done: Promise<void>;
};

function hash(value: string) {
  return createHash('sha256').update(value).digest();
}

function deviceId(value: string) {
  const bytes = hash(value).subarray(0, 16);
  bytes[6] = (bytes[6]! & 15) | 80;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function lines(stream: Readable, receive: (line: string) => void) {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    const parts = (pending + chunk).split('\n');
    pending = parts.pop()!;
    for (const line of parts) receive(line.replace(/\r$/, ''));
  });
}

export function startAirplay(o: {
  program: string; dir: string; computerId: string; port: number;
  onEvent(e: AirplayEvent): void;
  timings?: { quickExitMs?: number; retryMs?: number; codeMs?: number };
}): Airplay {
  const dir = join(o.dir, 'airplay');
  const copies = new Map<number, Copy>();
  const retries = new Map<number, ReturnType<typeof setTimeout>>();
  const quickExitMs = o.timings?.quickExitMs ?? 5000;
  const retryMs = o.timings?.retryMs ?? 30000;
  const codeMs = o.timings?.codeMs ?? 120000;
  let closed = false;
  let forgetting: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let announced: string | undefined;

  function clearCode(copy: Copy) {
    clearTimeout(copy.codeTimer);
    if (copy.code === undefined) return;
    copy.code = undefined;
    o.onEvent({ kind: 'code-gone', slot: copy.slot });
  }

  function end(copy: Copy) {
    if (copy.state === 'ended') return;
    const live = copy.state === 'live';
    copy.state = 'ended';
    copy.wake?.();
    if (live) o.onEvent({ kind: 'stopped', deviceId: copy.phone!.deviceId });
    clearCode(copy);
    o.onEvent({ kind: 'slot-gone', slot: copy.slot });
    if (announced === copy.name) announced = undefined;
    const child = copy.child;
    if (child && child.exitCode === null && child.signalCode === null && child.pid) {
      child.kill('SIGTERM');
      copy.killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 2000);
    }
  }

  function spareNumber() {
    let n = 0;
    while (n < 9 && copies.get(n)?.state === 'live') n++;
    return n;
  }

  function reconcile() {
    if (closed || forgetting) return;
    const n = spareNumber();
    for (const copy of copies.values()) {
      if (copy.n > n && copy.state !== 'live' && !copy.code) end(copy);
    }
    for (const [number, timer] of retries) if (number > n) {
      clearTimeout(timer);
      retries.delete(number);
    }
    if (n === 9) return;
    const copy = copies.get(n);
    if (!copy && !retries.has(n)) startCopy(n);
    else if (copy?.state === 'spare' && announced !== copy.name) {
      announced = copy.name;
      o.onEvent({ kind: 'airplay', name: copy.name });
    }
  }

  function read(copy: Copy, line: string) {
    if (copy.state === 'ended') return;
    if (line === 'Initialized server socket(s)' && copy.state === 'starting') {
      copy.state = 'spare';
      reconcile();
      return;
    }
    if (copy.state !== 'spare') return;
    const pin = /^\*\*\* CLIENT MUST NOW ENTER PIN = "(\d{4})" AS AIRPLAY PASSWORD$/.exec(line);
    if (pin) {
      clearTimeout(copy.codeTimer);
      if (copy.code !== pin[1]) {
        copy.code = pin[1]!;
        o.onEvent({ kind: 'code', slot: copy.slot, code: copy.code });
      }
      copy.codeTimer = setTimeout(() => { clearCode(copy); reconcile(); }, codeMs);
      return;
    }
    const request = /^connection request from (.*) \([^()]+\) with deviceID = (\S+)$/.exec(line);
    if (request) {
      clearCode(copy);
      copy.phone = { deviceId: deviceId(request[2]!), name: cleanName(request[1]!) || 'iPhone or iPad' };
      // Keep this copy until the following mirroring-start line.
      return;
    }
    if (line === 'raop_rtp_mirror starting mirroring' && copy.phone) {
      for (const old of copies.values()) if (old !== copy && old.state === 'live' && old.phone?.deviceId === copy.phone.deviceId) end(old);
      clearCode(copy);
      copy.state = 'live';
      if (announced === copy.name) announced = undefined;
      o.onEvent({ kind: 'connected', ...copy.phone, audio: true, slot: copy.slot });
      reconcile();
    }
  }

  function startCopy(n: number) {
    const copy: Copy = { n, slot: randomUUID(), name: n ? `Chill Mirroring ${n + 1}` : 'Chill Mirroring',
      state: 'starting', messages: [], done: Promise.resolve() };
    copies.set(n, copy);
    copy.done = run(copy);
  }

  async function run(copy: Copy) {
    let problem: string | undefined;
    let retryDelay = retryMs;
    let lastError: string | undefined;
    let lastStderr: string | undefined;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const linked = new Promise<void>(resolve => { copy.wake = resolve; });
      copy.bridge = await openBridge({
        onSignal: message => {
          if (copy.state !== 'ended') o.onEvent({ kind: 'slot-signal', slot: copy.slot, message });
        },
        onPictureEnd: () => {
          if (copy.state === 'live') {
            copy.pictureEnded = true;
            end(copy);
            reconcile();
          }
        },
        onLinked: () => copy.wake?.(),
        onLinkLost: () => {
          if (copy.state !== 'ended' && !copy.child) {
            problem = 'no network';
            retryDelay = Math.min(retryMs, 5000);
          }
          end(copy);
          reconcile();
        },
      });
      if (copy.state !== 'ended') {
        for (const m of copy.messages.splice(0)) copy.bridge.handle(m);
      }
      await linked;
      copy.wake = undefined;
      if (copy.state === 'ended') return;
      const hardware = '02:' + [...hash(`${o.computerId}/${copy.n}`).subarray(0, 5)].map(byte => byte.toString(16).padStart(2, '0')).join(':');
      const started = Date.now();
      const child = spawn(o.program, [
        '-n', copy.name, '-nh', '-p', String(o.port + 10 * copy.n), '-m', hardware,
        '-key', join(dir, `${copy.n}.key`), '-pin', '-reg', join(dir, `${copy.n}.clients`),
        '-s', '1600x1600@60', '-fps', '30', '-vs', 'fakesink', '-as', 'fakesink',
        '-vrtp', `config-interval=-1 pt=96 aggregate-mode=zero-latency ! rtpstreampay ! tcpclientsink host=127.0.0.1 port=${copy.bridge.picturePort} sync=false`,
        '-artp', `pt=96 ! rtpL16depay ! audioconvert ! audioresample ! opusenc frame-size=10 ! rtpopuspay pt=111 ! rtpstreampay ! tcpclientsink host=127.0.0.1 port=${copy.bridge.soundPort} sync=false`,
      ], { env: { ...process.env, UXPLAYRC: '/dev/null' }, stdio: ['ignore', 'pipe', 'pipe'] });
      copy.child = child;
      let spawnError: NodeJS.ErrnoException | undefined;
      let unexpectedExit = false;
      let quickExit = false;
      child.on('error', error => { spawnError = error; unexpectedExit = copy.state !== 'ended'; });
      child.once('exit', (code, signal) => {
        // An unexpected crash can close its picture socket before Node reports the exit.
        const crashed = (code !== null && code !== 0) || (signal !== null && signal !== 'SIGTERM' && signal !== 'SIGKILL');
        unexpectedExit = copy.state !== 'ended' || (copy.pictureEnded === true && crashed);
        quickExit = Date.now() - started < quickExitMs;
        end(copy);
        reconcile();
      });
      function receive(line: string) {
        if (line.startsWith('*** ERROR: ')) lastError = line.slice(11);
        read(copy, line);
      }
      lines(child.stdout, receive);
      lines(child.stderr, line => { lastStderr = line; receive(line); });
      const code = await new Promise<number | null>(resolve => child.once('close', resolve));
      if (unexpectedExit && (spawnError || quickExit)) {
        problem = spawnError?.code === 'ENOENT' ? "UxPlay isn't installed"
          : lastError || lastStderr || spawnError?.message || `UxPlay stopped (${code})`;
      }
    } catch (error) {
      if (copy.state !== 'ended') problem = error instanceof Error ? error.message : String(error);
    } finally {
      clearTimeout(copy.killTimer);
      end(copy);
      if (problem && !closed && !forgetting && copy.n === spareNumber()) {
        announced = undefined;
        o.onEvent({ kind: 'airplay', problem });
        retries.set(copy.n, setTimeout(() => {
          retries.delete(copy.n);
          reconcile();
        }, retryDelay));
      }
      try { await copy.bridge?.close(); }
      finally {
        copies.delete(copy.n);
        reconcile();
      }
    }
  }

  function cancelRetries() {
    for (const timer of retries.values()) clearTimeout(timer);
    retries.clear();
  }

  reconcile();
  return {
    send(slot, m) {
      const copy = [...copies.values()].find(copy => copy.slot === slot && copy.state !== 'ended');
      if (copy?.bridge) copy.bridge.handle(m);
      else if (copy) copy.messages.push(m);
    },
    disconnect(id) {
      const copy = [...copies.values()].find(copy => copy.state !== 'ended' &&
        (copy.slot === id || (copy.state === 'live' && copy.phone?.deviceId === id)));
      if (!copy) return false;
      end(copy);
      reconcile();
      return true;
    },
    forget() {
      if (closed) return Promise.resolve();
      forgetting ??= Promise.resolve().then(async () => {
        cancelRetries();
        const waiting = [...copies.values()].filter(copy => copy.state !== 'live');
        for (const copy of waiting) end(copy);
        await Promise.all(waiting.map(copy => copy.done));
        for (let n = 0; n < 9; n++) {
          rmSync(join(dir, `${n}.key`), { force: true });
          rmSync(join(dir, `${n}.clients`), { force: true });
        }
      }).finally(() => { forgetting = undefined; reconcile(); });
      return forgetting;
    },
    close() {
      if (closing) return closing;
      closed = true;
      cancelRetries();
      for (const copy of copies.values()) end(copy);
      closing = Promise.all([...copies.values()].map(copy => copy.done)).then(async () => { await forgetting; });
      return closing;
    },
  };
}
