import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync, mkdirSync, copyFileSync, chmodSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { RTCPeerConnection, useH264, useOPUS } from 'werift';
import { startAirplay } from '../src/main/airplay.ts';
import type { AirplayEvent } from '../src/main/airplay.ts';

const fake = fileURLToPath(new URL('./fake-uxplay.mjs', import.meta.url));
const phone = 'AA:BB:CC:DD:EE:FF';
// Windows cannot start test/fake-uxplay.mjs through its #! line, so the tests that need it to start are skipped there.
const noFake = process.platform === 'win32' ? 'Windows cannot start test/fake-uxplay.mjs through its #! line' : false;

// Patient, as a slow Mac needed 7 s for the first start of GStreamer and struggles to play nine iPads at once.
async function until(check: () => boolean, timeout = 20000) {
  const end = Date.now() + timeout;
  while (!check()) {
    assert.ok(Date.now() < end, 'timed out waiting for event');
    await delay(5);
  }
}

async function fixture(t: TestContext, program = fake, timings = { quickExitMs: 500, retryMs: 1000, codeMs: 400 }, holdAnswer = false, open = false) {
  const dir = mkdtempSync(join(tmpdir(), 'chill-airplay-'));
  // All nine copies must stay below the screen tests, which start at 27400.
  const port = 27300;
  const events: AirplayEvent[] = [];
  const peers = new Map<string, RTCPeerConnection>();
  const answers = new Set<string>();
  const pendingAnswers = new Map<string, string>();
  const media = new Set<string>();
  const jobs = new Set<Promise<void>>();
  const sounds: [string, number][] = [];
  const waits: string[] = [];
  const airplay = startAirplay({
    program, dir, computerId: 'computer', port, timings, open, soundPort: 27290,
    onSound: (address, timingPort) => sounds.push([address, timingPort]),
    onSoundWait: address => waits.push(address),
    onEvent(e) {
      events.push(e);
      if (e.kind === 'slot-signal' && e.message.type === 'offer') {
        const peer = new RTCPeerConnection({
          codecs: { video: [useH264({ payloadType: 96, parameters: 'packetization-mode=1;profile-level-id=42e01f;level-asymmetry-allowed=1' })],
            audio: [useOPUS({ payloadType: 111, rtcpFeedback: [{ type: 'nack' }] })] },
          iceServers: [], iceUseDefaultStunServer: false, iceGatheringCompletion: 'standard',
        });
        peers.set(e.slot, peer);
        peer.onTrack.subscribe(track => track.onReceiveRtp.subscribe(() => media.add(track.kind)));
        peer.onIceCandidate.subscribe(candidate => {
          if (candidate) airplay.send(e.slot, { type: 'ice', candidate: candidate.candidate, sdpMid: candidate.sdpMid ?? null, sdpMLineIndex: candidate.sdpMLineIndex ?? null });
        });
        peer.connectionStateChange.subscribe(state => { if (state === 'connected') answers.add(e.slot); });
        const job = (async () => {
          await peer.setRemoteDescription(e.message as { type: 'offer'; sdp: string });
          for (const signal of events) if (signal.kind === 'slot-signal' && signal.slot === e.slot && signal.message.type === 'ice') {
            await peer.addIceCandidate({ ...signal.message, sdpMid: signal.message.sdpMid ?? undefined, sdpMLineIndex: signal.message.sdpMLineIndex ?? undefined });
          }
          await peer.setLocalDescription(await peer.createAnswer());
          if (holdAnswer) pendingAnswers.set(e.slot, peer.localDescription!.sdp);
          else airplay.send(e.slot, { type: 'answer', sdp: peer.localDescription!.sdp });
        })();
        jobs.add(job);
        void job.catch(() => {}).finally(() => jobs.delete(job));
      } else if (e.kind === 'slot-signal' && e.message.type === 'ice') {
        const peer = peers.get(e.slot);
        if (peer?.remoteDescription) void peer.addIceCandidate({ ...e.message, sdpMid: e.message.sdpMid ?? undefined, sdpMLineIndex: e.message.sdpMLineIndex ?? undefined }).catch(() => {});
      } else if (e.kind === 'slot-gone') {
        pendingAnswers.delete(e.slot);
        const peer = peers.get(e.slot);
        if (peer) void peer.close();
      }
    },
  });
  t.after(async () => {
    await airplay.close();
    await Promise.allSettled(jobs);
    await Promise.all([...peers.values()].map(p => p.close()));
    rmSync(dir, { recursive: true, force: true });
  });
  async function command(n: number, line: string) {
    const client = connect(port + n * 10, '127.0.0.1');
    try {
      await once(client, 'connect');
      client.write(line + '\n');
      let reply = '';
      for await (const chunk of client) reply += chunk;
      assert.equal(reply, 'ok\n');
    } finally { client.destroy(); }
  }
  function ready() {
    return events.filter(e => e.kind === 'airplay' && 'name' in e);
  }
  async function spare(count = 1) {
    await until(() => ready().length >= count);
    await until(() => [...peers.keys()].some(slot => answers.has(slot) && !events.some(e => e.kind === 'slot-gone' && e.slot === slot) && !events.some(e => e.kind === 'connected' && e.slot === slot)));
  }
  async function start(n = 0, id = phone, name = 'My iPad') {
    await command(n, `start ${id} ${name}`);
    await until(() => events.some(e => e.kind === 'connected' && e.name === name.slice(0, 64)));
    const event = events.findLast(e => e.kind === 'connected');
    assert.ok(event && event.kind === 'connected');
    return event;
  }
  function offers() {
    return events.filter(e => e.kind === 'slot-signal' && e.message.type === 'offer');
  }
  async function answer() {
    await until(() => pendingAnswers.size > 0);
    holdAnswer = false;
    for (const [slot, sdp] of pendingAnswers) airplay.send(slot, { type: 'answer', sdp });
    pendingAnswers.clear();
  }
  function history() {
    const file = join(dir, 'airplay', 'history.jsonl');
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line) as {
      event: 'start' | 'live' | 'exit'; pid: number; args: string[]; env: Record<string, string>;
    }) : [];
  }
  function oneSpare() {
    const waiting = new Set<number>();
    for (const entry of history()) {
      if (entry.event === 'start') waiting.add(entry.pid);
      else waiting.delete(entry.pid);
      assert.ok(waiting.size <= 1, 'two waiting programs overlap');
    }
  }
  // What each copy got on its stdin, by process.
  function stdin() {
    const file = join(dir, 'airplay', 'stdin.jsonl');
    const result = new Map<number, string>();
    if (existsSync(file)) for (const line of readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)) {
      const { pid, text } = JSON.parse(line) as { pid: number; text: string };
      result.set(pid, (result.get(pid) ?? '') + text);
    }
    return result;
  }
  return { airplay, events, dir, port, sounds, waits, stdin, command, spare, start, media, offers, answer, ready, history, oneSpare };
}

test('UxPlay starts only once the page is linked', { skip: noFake }, async t => {
  const f = await fixture(t, fake, undefined, true);
  await until(() => f.offers().length === 1);
  await delay(400);
  assert.ok(!f.events.some(e => e.kind === 'airplay' && 'name' in e));
  const client = connect(f.port, '127.0.0.1');
  try { await assert.rejects(once(client, 'connect'), { code: 'ECONNREFUSED' }); }
  finally { client.destroy(); }
  await f.answer();
  await f.spare();
  await f.command(0, 'code 1234');
});

test('without a link it reports no network and tries again later, not in a loop', { skip: noFake }, async t => {
  const f = await fixture(t, fake, { quickExitMs: 500, retryMs: 600, codeMs: 400 }, true);
  await until(() => f.offers().length === 1);
  const started = Date.now();
  await until(() => f.events.some(e => e.kind === 'airplay' && 'problem' in e), 12000);
  assert.ok(Date.now() - started >= 9800);
  assert.deepEqual(f.events.filter(e => e.kind === 'airplay'), [{ kind: 'airplay', problem: 'no network' }]);
  await delay(250);
  assert.equal(f.offers().length, 1);
  await until(() => f.offers().length === 2);
  await f.answer();
  await f.spare();
});

test('disconnect, forget and close work while waiting for a link', { skip: noFake }, async t => {
  const f = await fixture(t, fake, undefined, true);
  await until(() => f.offers().length === 1);
  const first = f.offers()[0];
  assert.ok(first?.kind === 'slot-signal');
  assert.equal(f.airplay.disconnect(first.slot), true);
  await until(() => f.offers().length === 2);
  await f.airplay.forget();
  await until(() => f.offers().length === 3);
  await f.airplay.close();
  assert.equal(f.events.filter(e => e.kind === 'slot-gone').length, 3);
  assert.ok(!f.events.some(e => e.kind === 'airplay'));
  const client = connect(f.port, '127.0.0.1');
  try { await assert.rejects(once(client, 'connect'), { code: 'ECONNREFUSED' }); }
  finally { client.destroy(); }
});

test('the spare is announced, and an iPhone that starts becomes a connected phone', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  const e = await f.start();
  assert.equal(e.audio, true);
  assert.equal(e.name, 'My iPad');
  assert.match(e.deviceId, /^[\da-f-]{36}$/);
  assert.match(e.slot, /^[\da-f-]{36}$/);
  await until(() => f.media.has('video') && f.media.has('audio'));
});

test('every copy has the original identity and a different port', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  await f.start();
  await f.spare(2);
  await f.start(1, 'BB:BB:CC:DD:EE:FF', 'Second iPad');
  await f.spare(3);
  const hardware = '02:' + createHash('sha256').update('computer/0').digest('hex').slice(0, 10).match(/../g)!.join(':');
  const starts = f.history().filter(entry => entry.event === 'start');
  assert.equal(starts.length, 3);
  for (const [n, { args }] of starts.entries()) {
    for (const [flag, value] of [
      ['-n', 'Chill Mirroring'], ['-m', hardware], ['-key', join(f.dir, 'airplay', '0.key')],
      ['-reg', join(f.dir, 'airplay', '0.clients')], ['-p', String(f.port + 10 * n)],
    ] as const) assert.equal(args[args.indexOf(flag) + 1], value);
  }
  assert.deepEqual(f.ready(), Array.from({ length: 3 }, () => ({ kind: 'airplay', name: 'Chill Mirroring' })));
  f.oneSpare();
});

test('open starts without a code or registration, keeping the original identity', { skip: noFake }, async t => {
  const f = await fixture(t, fake, undefined, false, true);
  await f.spare();
  const args = f.history()[0]!.args;
  assert.ok(!args.includes('-pin'));
  assert.ok(!args.includes('-reg'));
  const hardware = '02:' + createHash('sha256').update('computer/0').digest('hex').slice(0, 10).match(/../g)!.join(':');
  for (const [flag, value] of [
    ['-n', 'Chill Mirroring'], ['-m', hardware], ['-key', join(f.dir, 'airplay', '0.key')],
  ] as const) assert.equal(args[args.indexOf(flag) + 1], value);
  assert.ok(!existsSync(join(f.dir, 'airplay', '0.clients')));
});

test('changing open replaces the spare, keeps live devices and ignores the same value', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  const live = await f.start();
  await f.spare(2);
  const starts = () => f.history().filter(entry => entry.event === 'start');
  const clients = join(f.dir, 'airplay', '0.clients');
  writeFileSync(clients, 'remembered');
  f.airplay.setOpen(true);
  await f.spare(3);
  assert.equal(starts().length, 3);
  assert.ok(!starts()[2]!.args.includes('-pin'));
  assert.ok(!starts()[2]!.args.includes('-reg'));
  f.airplay.setOpen(true);
  await delay(400);
  assert.equal(f.offers().length, 3);
  const guest = await f.start(1, 'BB:BB:CC:DD:EE:FF', 'Guest');
  await f.spare(4);
  assert.ok(!starts()[3]!.args.includes('-pin'));
  f.airplay.setOpen(false);
  await f.spare(5);
  const args = starts()[4]!.args;
  assert.ok(args.includes('-pin'));
  assert.equal(args[args.indexOf('-reg') + 1], clients);
  assert.equal(readFileSync(clients, 'utf8'), 'remembered');
  f.airplay.setOpen(false);
  await delay(400);
  assert.equal(f.offers().length, 5);
  assert.ok(!f.events.some(e => e.kind === 'slot-gone' && (e.slot === live.slot || e.slot === guest.slot)));
  assert.ok(!f.events.some(e => e.kind === 'stopped'));
  f.oneSpare();
  await f.airplay.close();
  f.airplay.setOpen(true);
  assert.equal(f.offers().length, 5);
});

test('opening while a code is shown removes the code and its slot', { skip: noFake }, async t => {
  const f = await fixture(t, fake, { quickExitMs: 500, retryMs: 1000, codeMs: 10000 });
  await f.spare();
  await f.command(0, 'code 1234');
  await until(() => f.events.some(e => e.kind === 'code'));
  const code = f.events.find(e => e.kind === 'code')!;
  f.airplay.setOpen(true);
  assert.ok(f.events.some(e => e.kind === 'code-gone' && e.slot === code.slot));
  assert.ok(f.events.some(e => e.kind === 'slot-gone' && e.slot === code.slot));
  await f.spare(2);
  f.oneSpare();
});

test('changing open during forget uses the new value after forget completes', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  const forgetting = f.airplay.forget();
  f.airplay.setOpen(true);
  await forgetting;
  await f.spare(2);
  assert.ok(!f.history().filter(e => e.event === 'start').at(-1)!.args.includes('-pin'));
  assert.equal(f.offers().length, 2);
  f.oneSpare();
});

test('changing open during retry waits for the retry', { skip: noFake }, async t => {
  const f = await fixture(t, fake, { quickExitMs: 5000, retryMs: 1000, codeMs: 400 });
  await f.spare();
  await f.command(0, 'crash');
  await until(() => f.events.some(e => e.kind === 'airplay' && 'problem' in e));
  f.airplay.setOpen(true);
  await delay(400);
  assert.equal(f.offers().length, 1);
  await f.spare(2);
  assert.ok(!f.history().filter(e => e.event === 'start').at(-1)!.args.includes('-pin'));
  f.oneSpare();
});

test('a running spare stays when a lower number becomes free', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  const e = await f.start();
  await f.spare(2);
  f.airplay.disconnect(e.deviceId);
  await until(() => f.history().some(entry => entry.event === 'exit'));
  await delay(400);
  assert.equal(f.offers().length, 2);
  const next = await f.start(1, 'BB:BB:CC:DD:EE:FF', 'Second iPad');
  assert.notEqual(next.deviceId, e.deviceId);
  await f.spare(3);
  assert.equal(f.history().filter(entry => entry.event === 'start').at(-1)!.args[4], String(f.port));
  f.oneSpare();
});

for (const action of ['cancel', 'crash']) {
  test('only one waiting copy exists through ' + action, { skip: noFake }, async t => {
    const f = await fixture(t, fake, { quickExitMs: 5000, retryMs: 300, codeMs: 3000 });
    await f.spare();
    const e = await f.start();
    await f.spare(2);
    await f.command(1, 'code 1234');
    await until(() => f.events.some(event => event.kind === 'code'));
    const code = f.events.findLast(event => event.kind === 'code')!;
    f.airplay.disconnect(e.deviceId);
    await until(() => f.history().some(entry => entry.event === 'exit'));
    if (action === 'cancel') assert.equal(f.airplay.disconnect(code.slot), true);
    else {
      await f.command(1, 'crash');
      await until(() => f.events.some(event => event.kind === 'airplay' && 'problem' in event && event.problem === 'UxPlay stopped (1)'));
      const started = Date.now();
      assert.equal(f.offers().length, 2);
      await f.spare(3);
      assert.ok(Date.now() - started >= 200);
    }
    await f.spare(3);
    await delay(400);
    assert.equal(f.offers().length, 3);
    f.oneSpare();
  });
}

test('nine live copies leave no spare until a device leaves', { skip: noFake }, async t => {
  const f = await fixture(t);
  let first = '';
  for (let n = 0; n < 9; n++) {
    await f.spare(n + 1);
    const e = await f.start(n, 'AA:BB:CC:DD:EE:0' + n, 'iPad ' + n);
    if (n === 0) first = e.deviceId;
  }
  await delay(400);
  assert.equal(f.offers().length, 9);
  f.airplay.disconnect(first);
  await f.spare(10);
  assert.equal(f.history().filter(entry => entry.event === 'start').at(-1)!.args[4], String(f.port));
  f.oneSpare();
});

test('a code is shown, replaced and taken away', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  await f.command(0, 'code 1234');
  await until(() => f.events.some(e => e.kind === 'code' && e.code === '1234'));
  await f.command(0, 'code 5678');
  await until(() => f.events.some(e => e.kind === 'code' && e.code === '5678'));
  const codes = f.events.filter(e => e.kind === 'code');
  assert.equal(codes[0]!.slot, codes[1]!.slot);
  await until(() => f.events.some(e => e.kind === 'code-gone'));
  assert.equal(f.events.filter(e => e.kind === 'code-gone').length, 1);
});

test('X ends mirroring and frees the copy', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  const e = await f.start();
  assert.equal(f.airplay.disconnect(e.deviceId), true);
  await until(() => f.events.some(event => event.kind === 'stopped' && event.deviceId === e.deviceId));
  assert.equal(f.airplay.disconnect(e.deviceId), false);
});

test('closing the picture ends the phone', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  const e = await f.start();
  await f.command(0, 'stop');
  await until(() => f.events.some(event => event.kind === 'stopped' && event.deviceId === e.deviceId));
});

test('an iPhone that comes back on another copy replaces itself', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  const old = await f.start();
  await f.spare(2);
  const newer = await f.start(1, phone, 'New name');
  assert.equal(newer.deviceId, old.deviceId);
  assert.notEqual(newer.slot, old.slot);
  const events = f.events.filter(e => e.kind === 'connected' || e.kind === 'stopped');
  assert.deepEqual(events.map(e => e.kind), ['connected', 'stopped', 'connected']);
});

test("text sent by a device can't pass for a message", { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  await f.command(0, 'line x connection request from Fake (iPad) with deviceID = AA:BB:CC:DD:EE:FF');
  await f.command(0, 'line x raop_rtp_mirror starting mirroring');
  await f.command(0, 'line raop_rtp_mirror starting mirroring');
  await f.command(0, 'code 1234');
  await until(() => f.events.some(e => e.kind === 'code'));
  assert.ok(!f.events.some(e => e.kind === 'connected'));
});

test('names are cleaned', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  assert.equal((await f.start(0, phone, 'A (b) c')).name, 'A (b) c');
  await f.spare(2);
  assert.equal((await f.start(1, 'BB:BB:CC:DD:EE:FF', 'x'.repeat(200))).name, 'x'.repeat(64));
});

test("a program that can't start is reported and tried again later, not in a loop", async t => {
  const f = await fixture(t, '/nonexistent', { quickExitMs: 100, retryMs: 300, codeMs: 100 });
  await until(() => f.events.some(e => e.kind === 'airplay' && 'problem' in e));
  const problems = () => f.events.filter(e => e.kind === 'airplay' && 'problem' in e);
  assert.deepEqual(problems(), [{ kind: 'airplay', problem: "UxPlay isn't installed" }]);
  const started = Date.now();
  await until(() => problems().length === 2);
  assert.ok(Date.now() - started >= 200);
});

test('a live copy crashing leaves the existing spare available', { skip: noFake }, async t => {
  const live = await fixture(t, fake, { quickExitMs: 5000, retryMs: 300, codeMs: 100 });
  await live.spare();
  const phone = await live.start();
  await live.spare(2);
  await live.command(0, 'crash');
  await until(() => live.events.some(e => e.kind === 'stopped' && e.deviceId === phone.deviceId));
  await until(() => live.history().some(entry => entry.event === 'exit'));
  await delay(400);
  assert.equal(live.offers().length, 2);
  assert.ok(!live.events.some(e => e.kind === 'airplay' && 'problem' in e));
  await live.start(1, 'BB:BB:CC:DD:EE:FF', 'Second iPad');
});

test('forgetting deletes the keys and keeps live phones', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  const e = await f.start();
  await f.spare(2);
  const files = Array.from({ length: 9 }, (_, n) =>
    ['key', 'clients'].map(ext => join(f.dir, 'airplay', `${n}.${ext}`))).flat();
  for (const file of files) writeFileSync(file, 'old');
  await f.airplay.forget();
  for (const file of files) assert.ok(!existsSync(file));
  assert.ok(!f.events.some(event => event.kind === 'stopped' && event.deviceId === e.deviceId));
});

test('closing leaves nothing running', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  await f.start();
  await f.spare(2);
  await f.airplay.close();
  for (const n of [0, 1]) {
    const client = connect(f.port + n * 10, '127.0.0.1');
    try { await assert.rejects(once(client, 'connect'), { code: 'ECONNREFUSED' }); }
    finally { client.destroy(); }
  }
});

test('bundled GStreamer paths are set only when the plugin folder exists', { skip: noFake }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chill-bundle-'));
  const program = join(dir, 'uxplay');
  copyFileSync(fake, program);
  chmodSync(program, 0o755);
  const f = await fixture(t, program);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await f.spare();
  const env = f.history()[0]!.env;
  assert.equal(env.CHILL_STDIN, '1');
  for (const key of ['GST_PLUGIN_SYSTEM_PATH_1_0', 'GST_PLUGIN_PATH_1_0', 'GST_REGISTRY_1_0', 'GST_PLUGIN_SCANNER_1_0']) {
    assert.equal(env[key], process.env[key]);
  }
  mkdirSync(join(dir, 'gstreamer-1.0'));
  f.airplay.setOpen(true);
  await f.spare(2);
  const bundled = f.history().filter(e => e.event === 'start').at(-1)!.env;
  assert.equal(bundled.GST_PLUGIN_SYSTEM_PATH_1_0, join(dir, 'gstreamer-1.0'));
  assert.equal(bundled.GST_PLUGIN_PATH_1_0, '');
  assert.equal(bundled.GST_REGISTRY_1_0, join(f.dir, 'airplay', 'registry.bin'));
  assert.equal(bundled.GST_PLUGIN_SCANNER_1_0, process.env.GST_PLUGIN_SCANNER_1_0);
  writeFileSync(join(dir, 'gst-plugin-scanner'), '');
  f.airplay.setOpen(false);
  await f.spare(3);
  assert.equal(f.history().filter(e => e.event === 'start').at(-1)!.env.GST_PLUGIN_SCANNER_1_0, join(dir, 'gst-plugin-scanner'));
});

test('a sound line calls onSound and bad lines do not', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  await f.command(0, 'line chill sound 192.168.1.5 6001');
  for (const bad of ['chill sound 192.168.1.5 0', 'chill sound 192.168.1.5 65536', 'chill sound 192.168.1.5 600100',
    'chill sound 300.1.1.1 6001', 'chill sound name 6001', 'chill sound 192.168.1.5', 'chill sound 192.168.1.5 6001 x',
    ' chill sound 192.168.1.5 6001', 'x chill sound 192.168.1.5 6001']) await f.command(0, 'line ' + bad);
  await f.command(0, 'line chill sound fe80::1 1');
  await until(() => f.sounds.length >= 2);
  await delay(200);
  assert.deepEqual(f.sounds, [['192.168.1.5', 6001], ['fe80::1', 1]]);
});

test('a wait line calls onSoundWait, bad ones do not, and it is not a sound line', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  await f.command(0, 'line chill sound wait 192.168.1.5');
  for (const bad of ['chill sound wait', 'chill sound wait ', 'chill sound wait name', 'chill sound wait 300.1.1.1',
    'chill sound wait 192.168.1.5 x', 'chill sound wait 192.168.1.5 6001', 'chill sound wait  192.168.1.5',
    ' chill sound wait 192.168.1.5', 'x chill sound wait 192.168.1.5']) await f.command(0, 'line ' + bad);
  await f.command(0, 'line chill sound wait fe80::1');
  await until(() => f.waits.length >= 2);
  await delay(200);
  assert.deepEqual(f.waits, ['192.168.1.5', 'fe80::1']);
  assert.deepEqual(f.sounds, []);
});

test('sound reaches a running copy, a live one next to a spare one, and only with a real address', { skip: noFake }, async t => {
  const f = await fixture(t);
  await f.spare();
  f.airplay.sound('x');
  f.airplay.sound('1.2.3.4\nquit');
  f.airplay.sound('192.168.1.5');
  await until(() => f.stdin().size === 1);
  await until(() => [...f.stdin().values()][0] === 'sound 192.168.1.5\n');
  await delay(100);
  assert.deepEqual([...f.stdin().values()], ['sound 192.168.1.5\n']);

  await f.start();
  await f.spare(2);
  f.airplay.sound('192.168.1.6');
  await until(() => f.stdin().size === 2 && [...f.stdin().values()].every(text => text.endsWith('sound 192.168.1.6\n')));
  await delay(100);
  assert.deepEqual([...f.stdin().values()].sort(), ['sound 192.168.1.5\nsound 192.168.1.6\n', 'sound 192.168.1.6\n']);

  await f.airplay.close();
  assert.doesNotThrow(() => f.airplay.sound('192.168.1.5'));
});
