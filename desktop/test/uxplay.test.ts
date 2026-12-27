// Talks to the real UxPlay the way a device does. Runs once uxplay/build.sh has built it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createCipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const program = fileURLToPath(new URL('../uxplay/out/uxplay', import.meta.url));
const skip = existsSync(program) ? false : 'uxplay/build.sh has not been run';
const raw = (key: KeyObject) => new Uint8Array(key.export({ type: 'spki', format: 'der' }) as Buffer).subarray(-32);
const id = 'AA:BB:CC:DD:EE:FF';
// The request that starts a session: a binary property list with deviceID (as above), model iPad, name Stranger, and empty ekey and eiv.
const start = Buffer.from('YnBsaXN0MDDVAQIDBAUGBwgJClhkZXZpY2VJRFNlaXZUZWtleVVtb2RlbFRuYW1lXxARQUE6QkI6Q0M6REQ6RUU6RkZPEBAAAAAAAAAAAAAAAAAAAAAATxBIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVGlQYWRYU3RyYW5nZXIIExwgJSswRFeipwAAAAAAAAEBAAAAAAAAAAsAAAAAAAAAAAAAAAAAAACw', 'base64');

function device() {
  const ed = generateKeyPairSync('ed25519'), x = generateKeyPairSync('x25519');
  const hello = Buffer.concat([Buffer.from([1, 0, 0, 0]), raw(x.publicKey), raw(ed.publicKey)]);
  return {
    key: Buffer.from(raw(ed.publicKey)).toString('base64'),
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
      socket.write(Buffer.concat([Buffer.from(`${method} ${url} RTSP/1.0\r\nCSeq: ${++n}\r\nContent-Length: ${body.length}\r\n\r\n`), body]));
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

async function uxplay(t: TestContext, port: number, remembered?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'chill-uxplay-'));
  if (remembered) writeFileSync(join(dir, 'clients'), `${remembered},${id},Known\n`);
  const child = spawn(program, ['-n', 'Chill Test', '-nh', '-p', String(port), '-m', '02:11:22:33:44:66', '-key', join(dir, 'key'),
    '-pin', '-reg', join(dir, 'clients'), '-vs', '0', '-as', '0'], { env: { ...process.env, UXPLAYRC: '/dev/null' } });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', text => { output += text; });
  t.after(async () => {
    if (child.exitCode === null) await new Promise(done => { child.once('exit', done); child.kill(); });
    rmSync(dir, { recursive: true, force: true });
  });
  const says = async (text: string | RegExp, ms = 5000) => {
    for (const until = Date.now() + ms; Date.now() < until; await new Promise(done => setTimeout(done, 20))) if (output.match(text)) return true;
    return false;
  };
  assert.ok(await says('Initialized server socket'), output);
  return { says, line: () => dial(port + 1) };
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
  assert.equal((await (await line()).ask('SETUP', 'rtsp://x/1', start)).code, 470, 'straight to the start');
  assert.equal(await says('connection request from', 300), false);
});

test('UxPlay lets a remembered device in without a code', { skip }, async t => {
  const known = device();
  const { says, line } = await uxplay(t, 27280, known.key);
  const c = await line();
  assert.equal(await known.verified(c), true);
  void c.ask('SETUP', 'rtsp://x/1', start);
  assert.ok(await says(/^connection request from Stranger \(iPad\) with deviceID = AA:BB:CC:DD:EE:FF$/m));
});

test('UxPlay reports the code straight away', { skip }, async t => {
  const { says, line } = await uxplay(t, 27270);
  assert.equal((await (await line()).ask('POST', '/pair-pin-start')).code, 200);
  assert.ok(await says(/^\*\*\* CLIENT MUST NOW ENTER PIN = "\d{4}" AS AIRPLAY PASSWORD$/m));
});
