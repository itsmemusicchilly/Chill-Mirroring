// Talks to the real UxPlay the way a device does. Runs once uxplay/build.sh has built it.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createCipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const win = process.platform === 'win32';
const program = fileURLToPath(new URL(win ? '../uxplay/out/uxplay.exe' : '../uxplay/out/uxplay', import.meta.url));
const skip = existsSync(program) ? false : 'UxPlay is not built (run uxplay/build.sh on Linux, build-mac.sh on Mac or build-windows.sh on Windows)';
// The environment the app gives the helper (see airplay.ts); the registry lives in a temporary folder removed after the tests.
const plugins = join(dirname(program), 'gstreamer-1.0');
const registry = existsSync(plugins) ? mkdtempSync(join(tmpdir(), 'chill-registry-')) : '';
const scanner = join(dirname(program), win ? 'gst-plugin-scanner.exe' : 'gst-plugin-scanner');
const helperEnv: NodeJS.ProcessEnv = {
  ...process.env, UXPLAYRC: win ? 'NUL' : '/dev/null',
  ...(registry && { GST_PLUGIN_SYSTEM_PATH_1_0: plugins, GST_PLUGIN_PATH_1_0: '', GST_REGISTRY_1_0: join(registry, 'registry.bin'),
    ...(existsSync(scanner) && { GST_PLUGIN_SCANNER_1_0: scanner }) }),
};
// A folder may still be in use just after a program ended on Windows.
const remove = (path: string) => rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
after(() => { if (registry) remove(registry); });
const raw = (key: KeyObject) => new Uint8Array(key.export({ type: 'spki', format: 'der' }) as Buffer).subarray(-32);
const id = 'AA:BB:CC:DD:EE:FF';
type Dict = Record<string, string | Buffer>;

// Apple's binary property lists, as far as one flat dictionary of short texts and data needs them.
function plist(dict: Dict) {
  const item = (value: string | Buffer) => {
    const data = Buffer.from(value), kind = typeof value === 'string' ? 0x50 : 0x40;
    return Buffer.concat([Buffer.from([kind | 15, 0x11, data.length >> 8, data.length & 255]), data]);
  };
  const keys = Object.keys(dict), n = keys.length;
  const objects = [Buffer.from([0xd0 | n, ...keys.map((_, i) => 1 + i), ...keys.map((_, i) => 1 + n + i)]),
    ...keys.map(item), ...Object.values(dict).map(item)];
  let at = 8;
  const table = Buffer.concat(objects.map(object => { const where = Buffer.alloc(2); where.writeUInt16BE(at); at += object.length; return where; }));
  const trailer = Buffer.alloc(32);
  trailer[6] = 2;
  trailer[7] = 1;
  trailer[15] = objects.length;
  trailer.writeUInt16BE(at, 30);
  return Buffer.concat([Buffer.from('bplist00'), ...objects, table, trailer]);
}
function unplist(b: Buffer): Record<string, Buffer> {
  const end = b.length - 32, size = b[end + 6]!, table = b.readUInt32BE(end + 28);
  const at = (i: number) => b.readUIntBE(table + i * size, size);
  const item = (i: number) => {
    let start = at(i), length = b[start++]! & 15;
    if (length === 15) { const bytes = 1 << (b[start++]! & 15); length = b.readUIntBE(start, bytes); start += bytes; }
    return b.subarray(start, start + length);
  };
  const top = at(0), n = b[top]! & 15;
  return Object.fromEntries(Array.from({ length: n }, (_, i) => [item(b[top + 1 + i]!).toString(), item(b[top + 1 + n + i]!)]));
}

// The request that starts a session.
const start = plist({ deviceID: id, model: 'iPad', name: 'Stranger', ekey: Buffer.alloc(72), eiv: Buffer.alloc(16) });

// What an iPhone does with the code typed on it (SRP-6a with SHA-1, RFC 5054's 2048-bit group, and Apple's longer key).
const N = BigInt('0x' + [
  'AC6BDB41324A9A9BF166DE5E1389582FAF72B6651987EE07FC3192943DB56050A37329CBB4A099ED8193E0757767A13DD52312AB4B03310DCD7F48A9DA04FD50',
  'E8083969EDB767B0CF6095179A163AB3661A05FBD5FAAAE82918A9962F0B93B855F97993EC975EEAA80D740ADBF4FF747359D041D5C33EA71D281E446B14773B',
  'CA97B43A23FB801676BD207A436C6481F1D2B9078717461A5B9D32E688F87748544523B524B0D57D5EA77A2775D2ECFA032CFBDBF52FB3786160279004E57AE6',
  'AF874E7303CE53299CCC041C7BC308D82A5698F3A8D0C38271AE35F8E9DBFBB694B5C803D89F7AE435DE236D525F54759B65E372FCD68EF20FA7111F9E4AFF73',
].join(''));
const sha1 = (...parts: (Buffer | string)[]) => parts.reduce((hash, part) => hash.update(part), createHash('sha1')).digest();
const number = (b: Buffer) => BigInt('0x' + b.toString('hex'));
const bytes = (n: bigint, size = 0) => { const hex = n.toString(16); return Buffer.from(hex.padStart(Math.max(size * 2, hex.length + hex.length % 2), '0'), 'hex'); };
function power(base: bigint, exponent: bigint) {
  let result = 1n;
  for (base %= N; exponent > 0n; exponent >>= 1n, base = base * base % N) if (exponent & 1n) result = result * base % N;
  return result;
}
async function typeCode(line: Line, code: string, key: Buffer) {
  const ask = async (dict: Dict) => line.ask('POST', '/pair-setup-pin', plist(dict));
  const { pk, salt } = unplist((await ask({ method: 'pin', user: id })).body);
  const a = number(randomBytes(32)), A = power(2n, a), B = number(pk!), s = bytes(number(salt!));
  const x = number(sha1(s, sha1(`${id}:${code}`))), k = number(sha1(bytes(N), bytes(2n, 256))), u = number(sha1(bytes(A, 256), bytes(B, 256)));
  const S = bytes(power(((B - k * power(2n, x)) % N + N) % N, a + u * x));
  const K = Buffer.concat([sha1(S, Buffer.from([0, 0, 0, 0])), sha1(S, Buffer.from([0, 0, 0, 1]))]);
  const mix = sha1(bytes(N)).map((byte, i) => byte ^ sha1(bytes(2n))[i]!);
  const answer = await ask({ pk: bytes(A), proof: sha1(Buffer.from(mix), sha1(id), s, bytes(A), bytes(B), K) });
  if (answer.code !== 200) return answer.code;
  const derive = (text: string) => createHash('sha512').update(text).update(K).digest().subarray(0, 16);
  const iv = derive('Pair-Setup-AES-IV');
  iv[15] = (iv[15]! + 1) & 255;
  const aes = createCipheriv('aes-128-gcm', derive('Pair-Setup-AES-Key'), iv);
  const epk = Buffer.concat([aes.update(key), aes.final()]);
  return (await ask({ epk, authTag: aes.getAuthTag() })).code;
}

function device() {
  const ed = generateKeyPairSync('ed25519'), x = generateKeyPairSync('x25519');
  const hello = Buffer.concat([Buffer.from([1, 0, 0, 0]), raw(x.publicKey), raw(ed.publicKey)]);
  return {
    key: Buffer.from(raw(ed.publicKey)),
    hello,
    async verified(line: Line) {
      const { body } = await line.ask('POST', '/pair-verify', hello);
      if (body.length !== 96) return false;
      const theirs = body.subarray(0, 32);
      const secret = diffieHellman({ privateKey: x.privateKey, publicKey: createPublicKey({
        key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), theirs]), format: 'der', type: 'spki' }) });
      const derive = (salt: string) => createHash('sha512').update(salt).update(secret).digest().subarray(0, 16);
      const aes = createCipheriv('aes-128-ctr', derive('Pair-Verify-AES-Key'), derive('Pair-Verify-AES-IV'));
      aes.update(Buffer.alloc(64)); // the computer's own signature used the first 64 bytes
      const signature = aes.update(sign(null, Buffer.concat([raw(x.publicKey), theirs]), ed.privateKey));
      return (await line.ask('POST', '/pair-verify', Buffer.concat([Buffer.alloc(4), signature]))).code === 200;
    },
  };
}

type Line = Awaited<ReturnType<typeof dial>>;
async function dial(port: number) {
  const socket = connect(port, '127.0.0.1');
  let got = Buffer.alloc(0), over = false, n = 0;
  socket.on('data', (data: Buffer) => { got = Buffer.concat([got, data]); });
  socket.on('close', () => { over = true; });
  socket.on('error', () => {});
  return {
    // UxPlay serves one device at a time, so a finished one has to leave.
    close: () => socket.destroy(),
    async ask(method: string, url: string, body = Buffer.alloc(0)) {
      got = Buffer.alloc(0);
      socket.write(Buffer.concat([Buffer.from(`${method} ${url} RTSP/1.0\r\nCSeq: ${++n}\r\nContent-Type: application/x-apple-binary-plist\r\nContent-Length: ${body.length}\r\n\r\n`), body]));
      for (const until = Date.now() + 2000; Date.now() < until && !over; await new Promise(done => setTimeout(done, 10))) {
        const end = got.indexOf('\r\n\r\n');
        if (end < 0) continue;
        const head = got.subarray(0, end).toString(), size = Number(/Content-Length: (\d+)/i.exec(head)?.[1] ?? 0);
        if (got.length >= end + 4 + size) return { code: Number(head.split(' ')[1]), body: got.subarray(end + 4) };
      }
      return { code: 0, body: Buffer.alloc(0) };
    },
  };
}

async function uxplay(t: TestContext, port: number, remembered?: Buffer, open = false) {
  const dir = mkdtempSync(join(tmpdir(), 'chill-uxplay-'));
  if (remembered) writeFileSync(join(dir, 'clients'), `${remembered.toString('base64')},${id},Known\n`);
  const child = spawn(program, ['-n', 'Chill Test', '-nh', '-p', String(port), '-m', '02:11:22:33:44:66', '-key', join(dir, 'key'),
    ...(open ? [] : ['-pin', '-reg', join(dir, 'clients')]), '-vs', '0', '-as', '0'], { env: helperEnv });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', text => { output += text; });
  t.after(async () => {
    if (child.exitCode === null) await new Promise(done => { child.once('exit', done); child.kill(); });
    remove(dir);
  });
  const says = async (text: string | RegExp, ms = 5000) => {
    for (const until = Date.now() + ms; Date.now() < until; await new Promise(done => setTimeout(done, 20))) {
      const found = output.match(text);
      if (found) return found;
    }
  };
  assert.ok(await says('Initialized server socket'), output);
  return { says, line: () => dial(port + 1), dir };
}

test('UxPlay refuses a device that never entered a code, whichever way it asks', { skip }, async t => {
  const { says, line } = await uxplay(t, 27290);
  const a = await line();
  await a.ask('POST', '/pair-setup', Buffer.alloc(32));
  assert.equal(await device().verified(a), false, 'older pairing request');
  a.close();
  const b = await line(), stranger = device();
  await b.ask('POST', '/pair-verify', stranger.hello);
  assert.equal(await stranger.verified(b), false, 'verification asked twice');
  b.close();
  assert.equal((await (await line()).ask('SETUP', 'rtsp://x/1', start)).code, 401, 'straight to the start');
  assert.equal(await says('connection request from', 300), undefined);
});

test('open UxPlay admits a device without a code and leaves remembered clients alone', { skip }, async t => {
  const known = device(), stranger = device();
  const { says, line, dir } = await uxplay(t, 27250, known.key, true);
  const clients = join(dir, 'clients');
  const before = readFileSync(clients, 'utf8');
  const c = await line();
  try {
    await c.ask('POST', '/pair-setup', Buffer.alloc(32));
    assert.equal(await stranger.verified(c), true);
    void c.ask('SETUP', 'rtsp://x/1', start);
    assert.ok(await says(/^connection request from Stranger \(iPad\) with deviceID = AA:BB:CC:DD:EE:FF$/m));
    assert.equal(await says('registered new client:', 300), undefined);
    assert.equal(readFileSync(clients, 'utf8'), before);
  } finally { c.close(); }
});

test('UxPlay lets a remembered device in without a code', { skip }, async t => {
  const known = device();
  const { says, line } = await uxplay(t, 27280, known.key);
  const c = await line();
  assert.equal(await known.verified(c), true);
  void c.ask('SETUP', 'rtsp://x/1', start);
  assert.ok(await says(/^connection request from Stranger \(iPad\) with deviceID = AA:BB:CC:DD:EE:FF$/m));
});

test('the right code lets a device in and is only needed once', { skip }, async t => {
  const { says, line } = await uxplay(t, 27270);
  const ipad = device(), first = await line();
  await first.ask('POST', '/pair-pin-start');
  const code = (await says(/^\*\*\* CLIENT MUST NOW ENTER PIN = "(\d{4})" AS AIRPLAY PASSWORD$/m))?.[1];
  assert.ok(code, 'the code is reported straight away');
  assert.equal(await typeCode(first, code, ipad.key), 200);
  assert.equal(await ipad.verified(first), true);
  void first.ask('SETUP', 'rtsp://x/1', start);
  assert.ok(await says('registered new client: Stranger'));
  first.close();

  assert.equal(await ipad.verified(await line()), true, 'next time');
});

test('a wrong code is refused', { skip }, async t => {
  const { says, line } = await uxplay(t, 27260);
  const stranger = device(), first = await line();
  await first.ask('POST', '/pair-pin-start');
  const code = (await says(/ENTER PIN = "(\d{4})"/))?.[1];
  assert.equal(await typeCode(first, code === '1234' ? '4321' : '1234', stranger.key), 470);
  assert.equal(await stranger.verified(first), false);
  assert.equal((await first.ask('SETUP', 'rtsp://x/1', start)).code, 401);
});

test('stdin EOF stops UxPlay and withdraws its advertisement', { skip }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chill-eof-'));
  const mdns = createRequire(import.meta.url)('multicast-dns')();
  const name = 'Chill EOF ' + process.pid;
  const records: { name: string; ttl: number; type: string; data: string }[] = [];
  mdns.on('response', (packet: { answers: typeof records }) => records.push(...packet.answers));
  // A Mac can keep programs off multicast, so there its own name service is asked, which UxPlay uses too.
  const browse = process.platform === 'darwin' ? spawn('dns-sd', ['-B', '_airplay._tcp', 'local']) : undefined;
  let browsed = '';
  browse?.stdout.on('data', data => { browsed += data; });
  t.after(() => { browse?.kill(); mdns.destroy(); remove(dir); });
  const args = ['-n', name, '-nh', '-p', '27240', '-m', '02:11:22:33:44:67',
    '-key', join(dir, 'key'), '-vs', '0', '-as', '0'];
  const child = spawn(program, args, { env: { ...helperEnv, CHILL_STDIN: '1' } });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  const exited = once(child, 'exit');
  const advertised = (ttl: boolean) => browse ? new RegExp(`${ttl ? 'Add' : 'Rmv'} .*${name}`).test(browsed) : records.some(r => r.type === 'PTR' && r.name === '_airplay._tcp.local' &&
    r.data.includes(name) && (r.ttl > 0) === ttl);
  for (let n = 0; n < 50 && !advertised(true); n++) {
    mdns.query('_airplay._tcp.local', 'PTR');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(advertised(true), 'advertised');
  child.stdin.end();
  for (let n = 0; n < 40 && child.exitCode === null; n++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(child.exitCode, 0);
  assert.deepEqual(await exited, [0, null]);
  for (let n = 0; n < 20 && !advertised(false); n++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(advertised(false), 'goodbye');
});

test('UxPlay answers on port + 7 when port + 1 is taken', { skip }, async t => {
  const base = 27310;
  // Node shares the port of an outgoing connection with other programs, so a listening server stands in for it.
  // It takes every address, as a Mac lets UxPlay share a port that is only taken on one.
  const holder = createServer(socket => socket.destroy());
  await new Promise<void>(resolve => holder.listen(base + 1, '0.0.0.0', resolve));
  t.after(() => holder.close());
  await uxplay(t, base);
  const b = await dial(base + 7);
  t.after(() => b.close());
  assert.notEqual((await b.ask('POST', '/pair-pin-start')).code, 0);
});

test('without CHILL_STDIN closing stdin leaves UxPlay running', { skip }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chill-no-eof-'));
  const child = spawn(program, ['-n', 'Chill No EOF', '-nh', '-p', '27230', '-key', join(dir, 'key'), '-vs', '0', '-as', '0'],
    { env: { ...helperEnv, CHILL_STDIN: '' } });
  t.after(async () => { if (child.exitCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; } remove(dir); });
  child.stdin.end();
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  for (let n = 0; n < 50 && !output.includes('Initialized server socket'); n++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.match(output, /Initialized server socket/);
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(child.exitCode, null);
  const c = await dial(27231);
  c.close();
});

test('SIGKILL of the parent ends UxPlay', { skip: skip || (process.platform !== 'linux' && 'requires Linux /proc') }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chill-parent-'));
  const parent = spawn(process.execPath, ['-e', `
    const child = require('node:child_process').spawn(process.argv[1], ['-n', 'Chill Parent', '-nh', '-p', '27220',
      '-key', process.argv[2], '-vs', '0', '-as', '0'], { stdio: ['pipe', 'inherit', 'inherit'],
      env: process.env });
    console.log('PID=' + child.pid);
  `, program, join(dir, 'key')], { env: { ...helperEnv, CHILL_STDIN: '1' } });
  let output = '';
  parent.stdout.on('data', chunk => { output += chunk; });
  t.after(() => {
    if (parent.exitCode === null && parent.signalCode === null) parent.kill('SIGKILL');
    const pid = Number(/PID=(\d+)/.exec(output)?.[1]);
    if (pid && alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    remove(dir);
  });
  for (let n = 0; n < 50 && !output.includes('Initialized server socket'); n++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.match(output, /Initialized server socket/);
  const pid = Number(/PID=(\d+)/.exec(output)?.[1]);
  assert.ok(pid);
  const exited = once(parent, 'exit');
  parent.kill('SIGKILL');
  await exited;
  function alive(pid: number) {
    try { return !/^\d+ \(.*\) Z /.test(readFileSync('/proc/' + pid + '/stat', 'utf8')); }
    catch { return false; }
  }
  for (let n = 0; n < 50 && alive(pid); n++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(alive(pid), false);
});

async function rtsp(port: number) {
  const socket = connect(port, '127.0.0.1');
  let got = '', over = false, n = 0;
  socket.setEncoding('utf8').on('data', (text: string) => { got += text; });
  socket.on('close', () => { over = true; });
  socket.on('error', () => {});
  return {
    close: () => socket.destroy(),
    get over() { return over; },
    get text() { return got; },
    // Waits until what arrived since the last send satisfies the check.
    async until(check: (text: string) => boolean, ms = 2000) {
      for (const until = Date.now() + ms; Date.now() < until && !over; await new Promise(done => setTimeout(done, 10))) {
        if (check(got)) return true;
      }
      return check(got);
    },
    send(method: string, headers: string[] = [], body = '') {
      got = '';
      const agent = 'User-Agent: Mirroring360/1.1.9.2';
      socket.write(`${method} rtsp://127.0.0.1/1 RTSP/1.0\r\nCSeq: ${++n}\r\n${agent}\r\n${headers.join('\r\n')}${headers.length ? '\r\n' : ''}Content-Length: ${body.length}\r\n\r\n${body}`);
    },
    async ask(method: string, headers: string[] = [], body = '') {
      this.send(method, headers, body);
      for (const until = Date.now() + 2000; Date.now() < until && !over; await new Promise(done => setTimeout(done, 10))) {
        if (got.includes('\r\n\r\n')) break;
      }
      const head = got.split('\r\n\r\n')[0]!;
      return { code: Number(head.split(' ')[1] ?? 0), head };
    },
  };
}

const sdp = (extra = '') => `v=0\r\nm=audio 0 RTP/AVP 96\r\na=rtpmap:96 mpeg4-generic/44100/2\r\na=fmtp:96 mode=AAC-eld; constantDuration=480\r\n${extra}`;
const transport = 'Transport: RTP/AVP/UDP;unicast;mode=screen;interleaved=0-1;timing_port=6001;control_port=6002;redundant=2';

async function sound(t: TestContext, port: number, variable: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'chill-sound-'));
  const child = spawn(program, ['-n', 'Chill Sound', '-nh', '-p', String(port), '-m', '02:11:22:33:44:68', '-key', join(dir, 'key'), '-vs', '0', '-as', '0'],
    { env: { ...helperEnv, CHILL_STDIN: '1', ...(variable ? { CHILL_SOUND_PORT: String(port + 100) } : {}) } });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', text => { output += text; });
  child.stdin.on('error', () => {});
  t.after(async () => {
    if (child.exitCode === null) await new Promise(done => { child.once('exit', done); child.stdin.end(); child.kill(); });
    remove(dir);
  });
  for (let n = 0; n < 50 && !output.includes('Initialized server socket'); n++) await new Promise(done => setTimeout(done, 100));
  assert.match(output, /Initialized server socket/);
  return { output: () => output, line: () => rtsp(port + 1), stdin: (text: string) => child.stdin.write(text) };
}

// ANNOUNCE of the phone, answered only as far as UxPlay holds it back.
async function announce(u: Awaited<ReturnType<typeof sound>>, a: Awaited<ReturnType<typeof rtsp>>) {
  a.send('ANNOUNCE', ['Content-Type: application/sdp'], sdp());
  assert.ok(await a.until(text => text.startsWith('RTSP/1.0 200 OK')), 'first text of the answer');
  for (let n = 0; n < 50 && !/^chill sound wait 127\.0\.0\.1$/m.test(u.output()); n++) await new Promise(done => setTimeout(done, 20));
  assert.match(u.output(), /^chill sound wait 127\.0\.0\.1$/m);
}
async function released(a: Awaited<ReturnType<typeof rtsp>>, cseq = 1) {
  assert.ok(await a.until(text => text.includes('\r\n\r\n')), 'rest of the answer');
  assert.match(a.text, /^RTSP\/1\.0 200 OK *\r\nServer: AirTunes\/[\d.]+\r\nCSeq: \d+\r\n\r\n$/);
  assert.match(a.text, new RegExp(`CSeq: ${cseq}\\r`));
}

test('UxPlay answers the sound handshake of Mirroring360 and reports the phone', { skip }, async t => {
  const u = await sound(t, 27320, true);
  const a = await u.line();
  await announce(u, a);
  assert.doesNotMatch(a.text, /\r\n/, 'nothing with a line end before the release');
  u.stdin('sound 127.0.0.1\n');
  await released(a);
  const setup = await a.ask('SETUP', [transport]);
  assert.equal(setup.code, 200);
  assert.match(setup.head, /Session: 1/);
  assert.match(setup.head, /Audio-Jack-Status: connected; type=analog/);
  assert.match(setup.head, /Transport: RTP\/AVP\/UDP;unicast;mode=record;server_port=27420;control_port=27421;timing_port=27422/);
  for (let n = 0; n < 50 && !/^chill sound 127\.0\.0\.1 6001$/m.test(u.output()); n++) await new Promise(done => setTimeout(done, 20));
  assert.match(u.output(), /^chill sound 127\.0\.0\.1 6001$/m);
  const record = await a.ask('RECORD');
  assert.equal(record.code, 200);
  assert.match(record.head, /Session: 1/);
  assert.match(record.head, /Audio-Latency: 11025/);
  assert.equal((await a.ask('SET_PARAMETER', ['Content-Type: text/parameters'], 'volume: -5.0\r\n')).code, 200);
  a.close();
});

test('UxPlay refuses sound with a key line, and the whole connection after it', { skip }, async t => {
  const u = await sound(t, 27330, true);
  for (const body of [sdp('a=rsaaeskey:AAAA\r\n'), sdp('a=fpaeskey:AAAA\r\n'), sdp('a=aeskey:AAAA\r\n'), sdp().replace('AAC-eld', 'AAC')]) {
    const a = await u.line();
    assert.equal((await a.ask('ANNOUNCE', ['Content-Type: application/sdp'], body)).code, 501);
    assert.equal((await a.ask('SETUP', [transport])).code, 501);
    assert.equal((await a.ask('RECORD')).code, 501);
    a.close();
  }
  assert.doesNotMatch(u.output(), /chill sound/);
  const b = await u.line();
  assert.equal((await b.ask('SETUP', [transport])).code, 501, 'setup without announce');
  b.close();
});

test('without CHILL_SOUND_PORT UxPlay still refuses Mirroring360 sound', { skip }, async t => {
  const u = await sound(t, 27340, false);
  const a = await u.line();
  assert.equal((await a.ask('ANNOUNCE', ['Content-Type: application/sdp'], sdp())).code, 501);
  a.close();
  assert.doesNotMatch(u.output(), /chill sound/);
});

test('a sound connection leaves other connections alone and closing it leaves UxPlay answering', { skip }, async t => {
  const u = await sound(t, 27350, true);
  const a = await u.line();
  await announce(u, a);
  u.stdin('sound 127.0.0.1\n');
  await released(a);
  const b = await dial(27351);
  assert.notEqual((await b.ask('POST', '/pair-pin-start')).code, 0);
  b.close();
  assert.equal(a.over, false);
  assert.equal((await a.ask('SETUP', [transport])).code, 200);
  a.close();
  const c = await dial(27351);
  assert.notEqual((await c.ask('POST', '/pair-pin-start')).code, 0);
  c.close();
});

test('a held ANNOUNCE answer goes on with spaces and only the right sound line releases it', { skip }, async t => {
  const u = await sound(t, 27360, true);
  const a = await u.line();
  await announce(u, a);
  const first = a.text.length;
  await new Promise(done => setTimeout(done, 2600));
  assert.match(a.text, /^RTSP\/1\.0 200 OK +$/, 'only spaces, no line end');
  assert.ok(a.text.length > first, 'at least one more space');
  u.stdin('sound 10.0.0.9\n');
  u.stdin('nonsense\n');
  u.stdin(`sound 127.0.0.1${' '.repeat(485)}\n`);
  await new Promise(done => setTimeout(done, 500));
  assert.doesNotMatch(a.text, /\r\n/, 'not released by the wrong lines');
  assert.equal(a.over, false);
  u.stdin('sound 127.0.0.1\n');
  await released(a);
  a.close();
});

test('another connection is answered quickly while a sound connection is held', { skip }, async t => {
  const u = await sound(t, 27370, true);
  const a = await u.line();
  await announce(u, a);
  for (let n = 0; n < 3; n++) {
    const began = Date.now(), b = await dial(27371);
    assert.notEqual((await b.ask('POST', '/pair-pin-start')).code, 0);
    assert.ok(Date.now() - began < 500, 'quick answer');
    b.close();
  }
  assert.doesNotMatch(a.text, /\r\n/);
  u.stdin('sound 127.0.0.1\n');
  await released(a);
  a.close();
});

test('a held connection that the client closes leaves UxPlay answering, also a new held one', { skip }, async t => {
  const u = await sound(t, 27380, true);
  const a = await u.line();
  await announce(u, a);
  a.close();
  await new Promise(done => setTimeout(done, 300));
  u.stdin('sound 127.0.0.1\n');   // nothing is held now
  const b = await dial(27381);
  assert.notEqual((await b.ask('POST', '/pair-pin-start')).code, 0);
  b.close();
  const c = await u.line();
  await announce(u, c);
  u.stdin('sound 127.0.0.1\n');
  await released(c);
  assert.equal((await c.ask('SETUP', [transport])).code, 200);
  c.close();
});
