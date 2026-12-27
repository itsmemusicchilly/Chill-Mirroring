import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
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

async function fixture(t: TestContext, timings?: { helloTimeoutMs?: number; pingIntervalMs?: number }) {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const events: ServerEvent[] = [];
  const settings: Settings = { computerId: 'computer', layout: 'standard', view: 'grid', order: [], trusted: {} };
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
  return { server, events, settings, connect, request };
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
  assert.deepEqual(f.events.map(e => e.kind), ['connected', 'request', 'request', 'connected']);
});

test('ping misses drop only the unresponsive phone', async t => {
  const f = await fixture(t);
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
    p.send(hello);
    assert.deepEqual(await p.next(), { type: 'pending' });
    waiters.push(p);
  }
  const fourth = await f.connect();
  fourth.send(hello);
  await until(() => fourth.ws.readyState === WebSocket.CLOSED);
  const large = await f.connect();
  large.send({ ...hello, name: 'x'.repeat(65536) });
  await until(() => large.ws.readyState === WebSocket.CLOSED);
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
