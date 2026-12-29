import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, connect as connectTCP } from 'node:net';
import { connect as connectTLS } from 'node:tls';
import { Server as HttpsServer } from 'node:https';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { startServer } from '../src/main/server.ts';
import type { ServerEvent } from '../src/main/server.ts';
import { loadOrCreateCert } from '../src/main/cert.ts';
import { issueToken, isTrusted } from '../src/main/trust.ts';
import type { Settings } from '../src/main/settings.ts';

const dir = mkdtempSync(join(tmpdir(), 'chill-server-'));
let pair: Awaited<ReturnType<typeof loadOrCreateCert>>;
before(async () => { pair = await loadOrCreateCert(dir); });
after(() => rmSync(dir, { recursive: true, force: true }));
const deviceId = '550e8400-e29b-41d4-a716-446655440000';
const hello = { type: 'hello', v: 1, deviceId, name: 'Phone', audio: false };
const offer = { type: 'offer', sdp: 'v=0' };
const ice = { type: 'ice', candidate: 'candidate:1', sdpMid: null, sdpMLineIndex: null };

async function until(check: () => boolean, timeout = 2000) {
  const end = Date.now() + timeout;
  while (!check()) {
    assert.ok(Date.now() < end, 'timed out waiting for event');
    await delay(5);
  }
}

async function fixture(t: TestContext, timings?: Parameters<typeof startServer>[0]['timings']) {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const events: ServerEvent[] = [];
  const settings: Settings = { computerId: 'computer', layout: 'standard', view: 'grid', order: [], autoAccept: false, trusted: {} };
  const server = await startServer({
    port, ...pair, timings, isTrusted: (id, token) => isTrusted(settings, id, token),
    issueToken: (id, name) => issueToken(settings, id, name), onEvent: event => events.push(event),
  });
  const clients: WebSocket[] = [];
  t.after(async () => {
    for (const client of clients) client.terminate();
    await server.close();
  });
  async function connect(options: WebSocket.ClientOptions = {}) {
    const ws = new WebSocket(`wss://127.0.0.1:${port}/`, { rejectUnauthorized: false, ...options });
    clients.push(ws);
    const messages: Record<string, unknown>[] = [];
    ws.on('message', data => messages.push(JSON.parse(data.toString())));
    await once(ws, 'open');
    return {
      ws, send: (m: object) => ws.send(JSON.stringify(m)),
      async next() {
        await until(() => messages.length > 0);
        return messages.shift()!;
      },
    };
  }
  function request() {
    const event = events.findLast(e => e.kind === 'request');
    assert.ok(event && event.kind === 'request');
    return event.connId;
  }
  return { server, events, settings, connect, request, port };
}

test('new phone is pending until accepted and signals before acceptance are ignored', async t => {
  const f = await fixture(t);
  const p = await f.connect();
  p.send(hello);
  assert.deepEqual(await p.next(), { type: 'pending' });
  p.send(offer);
  p.send(ice);
  await delay(50);
  assert.deepEqual(f.events.map(e => e.kind), ['request']);
  f.server.accept(f.request());
  const accepted = await p.next();
  assert.equal(accepted.type, 'accepted');
  assert.ok(isTrusted(f.settings, deviceId, accepted.token as string));
  p.send(offer);
  p.send(ice);
  await until(() => f.events.length === 4);
  assert.deepEqual(f.events.slice(1), [
    { kind: 'connected', deviceId, name: 'Phone', audio: false },
    { kind: 'signal', deviceId, message: offer },
    { kind: 'signal', deviceId, message: ice },
  ]);
});

test('trusted connection is immediate; wrong or missing token cannot affect it; accepted replacement is silent', async t => {
  const f = await fixture(t);
  const token = issueToken(f.settings, deviceId, 'Phone');
  const live = await f.connect();
  live.send({ ...hello, token });
  assert.deepEqual(await live.next(), { type: 'accepted', token });
  assert.deepEqual(f.events.map(e => e.kind), ['connected']);
  for (const claimed of ['wrong', undefined]) {
    const impostor = await f.connect();
    impostor.send({ ...hello, token: claimed });
    assert.deepEqual(await impostor.next(), { type: 'pending' });
    f.server.decline(f.request());
    assert.deepEqual(await impostor.next(), { type: 'declined' });
    await until(() => impostor.ws.readyState === WebSocket.CLOSED);
    assert.equal(live.ws.readyState, WebSocket.OPEN);
  }
  const replacement = await f.connect();
  replacement.send({ ...hello, token });
  assert.deepEqual(await replacement.next(), { type: 'accepted', token });
  await until(() => live.ws.readyState === WebSocket.CLOSED);
  await delay(100);
  assert.deepEqual(f.events.map(e => e.kind), ['connected', 'request', 'request', 'connected']);
});

test('ping misses drop only the unresponsive phone', async t => {
  const f = await fixture(t, { pingIntervalMs: 100 });
  const phone = await f.connect({ autoPong: false });
  phone.send(hello);
  await phone.next();
  f.server.accept(f.request());
  await phone.next();
  await until(() => phone.ws.readyState === WebSocket.CLOSED, 8000);
  assert.deepEqual(f.events.map(e => e.kind), ['request', 'connected', 'dropped']);
});

test('hello deadline, oversize and fourth waiting connection close independently', async t => {
  const f = await fixture(t, { helloTimeoutMs: 150 });
  const waiters = [];
  for (let i = 0; i < 3; i++) {
    const p = await f.connect();
    p.send({ ...hello, deviceId: randomUUID() });
    assert.deepEqual(await p.next(), { type: 'pending' });
    waiters.push(p);
  }
  const fourth = await f.connect();
  fourth.send(hello);
  await until(() => fourth.ws.readyState === WebSocket.CLOSED);
  const large = await f.connect();
  const largeClosed = once(large.ws, 'close');
  large.send({ ...hello, name: 'x'.repeat(3 * 1024 * 1024) });
  // Windows and Macs drop what was not read yet when the server cuts the connection, so the code can get lost.
  const code = (await largeClosed)[0];
  assert.ok(code === 1009 || (process.platform !== 'linux' && code === 1006), `closed with ${code}`);
  const silent = await f.connect();
  await until(() => silent.ws.readyState === WebSocket.CLOSED);
  assert.ok(waiters.every(p => p.ws.readyState === WebSocket.OPEN));
  assert.deepEqual(f.events.map(e => e.kind), ['request', 'request', 'request']);
});

test('stop, disconnect, unexpected close and waiting close have distinct events', async t => {
  const f = await fixture(t);
  const token = issueToken(f.settings, deviceId, 'Phone');
  for (const action of ['stop', 'disconnect', 'drop']) {
    const p = await f.connect();
    p.send({ ...hello, token });
    await p.next();
    if (action === 'stop') { p.send({ type: 'stop' }); p.ws.close(); }
    else if (action === 'disconnect') {
      f.server.disconnect(deviceId);
      assert.deepEqual(await p.next(), { type: 'stop' });
    } else p.ws.close();
    await until(() => p.ws.readyState === WebSocket.CLOSED);
    await until(() => f.events.length === (action === 'stop' ? 2 : action === 'disconnect' ? 4 : 6));
  }
  const p = await f.connect();
  p.send(hello);
  await p.next();
  p.ws.close();
  await until(() => f.events.length === 8);
  assert.deepEqual(f.events.map(e => e.kind), ['connected', 'stopped', 'connected', 'stopped', 'connected', 'dropped', 'request', 'request-gone']);
});

test('Origin is refused and hello must be first and unique', async t => {
  const f = await fixture(t);
  await assert.rejects(f.connect({ origin: 'https://example.com' }), /403/);
  const early = await f.connect();
  early.send(offer);
  await until(() => early.ws.readyState === WebSocket.CLOSED);
  const twice = await f.connect();
  twice.send(hello);
  await twice.next();
  twice.send(hello);
  await until(() => twice.ws.readyState === WebSocket.CLOSED);
  assert.deepEqual(f.events.map(e => e.kind), ['request', 'request-gone']);
});

test('accepting a pending claim replaces the live phone and routes signals to the new socket', async t => {
  const f = await fixture(t);
  const token = issueToken(f.settings, deviceId, 'Phone');
  const live = await f.connect();
  live.send({ ...hello, token });
  await live.next();
  const pending = await f.connect();
  pending.send({ ...hello, name: 'New name' });
  await pending.next();
  f.server.send(deviceId, { type: 'answer', sdp: 'old' });
  assert.deepEqual(await live.next(), { type: 'answer', sdp: 'old' });
  f.server.accept(f.request());
  const accepted = await pending.next();
  assert.notEqual(accepted.token, token);
  assert.ok(isTrusted(f.settings, deviceId, accepted.token as string));
  await until(() => live.ws.readyState === WebSocket.CLOSED);
  await delay(100);
  f.server.send(deviceId, { type: 'answer', sdp: 'new' });
  assert.deepEqual(await pending.next(), { type: 'answer', sdp: 'new' });
  assert.deepEqual(f.events.map(e => e.kind), ['connected', 'request', 'connected']);
});

test('occupied port rejects with EADDRINUSE', async t => {
  const probe = createServer();
  probe.listen(0);
  await once(probe, 'listening');
  t.after(() => new Promise<void>(resolve => probe.close(() => resolve())));
  const address = probe.address();
  assert.ok(address && typeof address !== 'string');
  await assert.rejects(startServer({
    port: address.port, ...pair, isTrusted: () => false,
    issueToken: () => '', onEvent: () => {},
  }), { code: 'EADDRINUSE' });
});


test('silent TCP and TLS sockets time out while accepted phone stays connected', async t => {
  const f = await fixture(t);
  const phone = await f.connect();
  phone.send(hello);
  await phone.next();
  f.server.accept(f.request());
  await phone.next();
  const tcp = connectTCP(f.port, '127.0.0.1');
  const tls = connectTLS({ port: f.port, host: '127.0.0.1', rejectUnauthorized: false });
  tcp.on('error', () => {});
  tls.on('error', () => {});
  tcp.resume();
  tls.resume();
  try {
    await once(tls, 'secureConnect');
    await until(() => tcp.destroyed && tls.destroyed, 6500);
    assert.equal(phone.ws.readyState, WebSocket.OPEN);
    phone.send(offer);
    await until(() => f.events.some(e => e.kind === 'signal'));
  } finally {
    tcp.destroy();
    tls.destroy();
  }
});

test('connection cap rejects the 101st TCP connection', async t => {
  const f = await fixture(t);
  const sockets = Array.from({ length: 101 }, () => connectTCP(f.port, '127.0.0.1'));
  try {
    for (const socket of sockets) socket.on('error', () => {});
    await until(() => sockets.some(socket => socket.destroyed), 1000);
    assert.equal(sockets.filter(socket => socket.destroyed).length, 1);
  } finally {
    for (const socket of sockets) socket.destroy();
  }
});

test('late HTTPS server errors are handled', async t => {
  const f = await fixture(t);
  const handles = (process as NodeJS.Process & { _getActiveHandles(): unknown[] })._getActiveHandles();
  const https = handles.find((handle): handle is HttpsServer =>
    handle instanceof HttpsServer && (handle.address() as { port?: number } | null)?.port === f.port);
  assert.ok(https);
  assert.doesNotThrow(() => https.emit('error', new Error('late server error')));
  const phone = await f.connect();
  phone.send(hello);
  assert.deepEqual(await phone.next(), { type: 'pending' });
});

test('waiting request expires with decline and exactly one request-gone', async t => {
  const f = await fixture(t, { pendingTimeoutMs: 80 });
  const phone = await f.connect();
  phone.send(hello);
  await phone.next();
  const connId = f.request();
  assert.deepEqual(await phone.next(), { type: 'declined' });
  await until(() => phone.ws.readyState === WebSocket.CLOSED);
  await delay(100);
  assert.deepEqual(f.events.slice(1), [{ kind: 'request-gone', connId }]);
});

test('a duplicate waiting device replaces its old request even at capacity', async t => {
  const f = await fixture(t);
  const old = await f.connect();
  old.send(hello);
  await old.next();
  const oldId = f.request();
  for (let i = 0; i < 2; i++) {
    const phone = await f.connect();
    phone.send({ ...hello, deviceId: randomUUID() });
    await phone.next();
  }
  const replacement = await f.connect();
  replacement.send(hello);
  assert.deepEqual(await replacement.next(), { type: 'pending' });
  await until(() => old.ws.readyState === WebSocket.CLOSED);
  assert.deepEqual(f.events.slice(3).map(e => e.kind), ['request-gone', 'request']);
  assert.deepEqual(f.events[3], { kind: 'request-gone', connId: oldId });
});

test('invalid messages remove pending and accepted state before the close handshake', async t => {
  const f = await fixture(t);
  for (const accepted of [false, true]) {
    const phone = await f.connect();
    phone.send(hello);
    await phone.next();
    const connId = f.request();
    if (accepted) {
      f.server.accept(connId);
      await phone.next();
    }
    const count = f.events.length;
    phone.ws.pause();
    phone.ws.send('invalid JSON');
    await until(() => f.events.length > count, 500);
    assert.equal(phone.ws.readyState, WebSocket.OPEN);
    const expected = accepted ? { kind: 'dropped', deviceId } : { kind: 'request-gone', connId };
    assert.deepEqual(f.events.slice(count), [expected]);
    phone.ws.resume();
    await until(() => phone.ws.readyState === WebSocket.CLOSED);
    await delay(50);
    assert.deepEqual(f.events.slice(count), [expected]);
  }
});

test('stale accept and decline are no-ops and decisions never emit request-gone', async t => {
  const f = await fixture(t);
  const first = await f.connect();
  first.send(hello);
  await first.next();
  const stale = f.request();
  f.server.decline(stale);
  assert.deepEqual(await first.next(), { type: 'declined' });
  await until(() => first.ws.readyState === WebSocket.CLOSED);
  const second = await f.connect();
  second.send(hello);
  await second.next();
  const current = f.request();
  f.server.accept(stale);
  f.server.decline(stale);
  await delay(100);
  assert.equal(second.ws.readyState, WebSocket.OPEN);
  assert.deepEqual(f.events.map(e => e.kind), ['request', 'request']);
  assert.equal(Object.keys(f.settings.trusted).length, 0);
  f.server.accept(current);
  assert.equal((await second.next()).type, 'accepted');
  f.server.accept(current);
  f.server.decline(current);
  await delay(100);
  assert.equal(second.ws.readyState, WebSocket.OPEN);
  assert.deepEqual(f.events.map(e => e.kind), ['request', 'request', 'connected']);
});

test('a phone disconnected while unreachable must be accepted again; one that heard the goodbye need not', async t => {
  const f = await fixture(t);
  const token = issueToken(f.settings, deviceId, 'Phone');
  const known = { ...hello, token };
  const lost = await f.connect();
  lost.send(known);
  await lost.next();
  lost.ws.terminate();
  await until(() => f.events.at(-1)?.kind === 'dropped');
  f.server.disconnect(deviceId);

  const back = await f.connect();
  back.send(known);
  assert.deepEqual(await back.next(), { type: 'pending' });
  f.server.accept(f.request());
  const accepted = await back.next();
  assert.equal(accepted.type, 'accepted');

  const closed = once(back.ws, 'close');
  f.server.disconnect(deviceId);
  assert.deepEqual(await back.next(), { type: 'stop' });
  await closed;
  await delay(50);
  const again = await f.connect();
  again.send({ ...hello, token: accepted.token });
  assert.equal((await again.next()).type, 'accepted');
});

test('closing notifies accepted and waiting phones', async t => {
  const f = await fixture(t);
  const live = await f.connect();
  live.send(hello);
  await live.next();
  f.server.accept(f.request());
  await live.next();
  const waiting = await f.connect();
  waiting.send({ ...hello, deviceId: randomUUID() });
  await waiting.next();

  await f.server.close();
  assert.deepEqual(await live.next(), { type: 'stop' });
  assert.deepEqual(await waiting.next(), { type: 'declined' });
});

test('closing finishes promptly when an accepted phone is paused', async t => {
  const f = await fixture(t);
  const phone = await f.connect();
  phone.send(hello);
  await phone.next();
  f.server.accept(f.request());
  await phone.next();
  phone.ws.pause();
  try {
    const start = Date.now();
    await f.server.close();
    assert.ok(Date.now() - start < 1100, 'closing took too long');
  } finally {
    phone.ws.resume();
  }
});
