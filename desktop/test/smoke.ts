import { _electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import Bonjour from 'bonjour-service';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startFakeMirroring360 } from './fake-mirroring360.ts';
import type { FakeMirroring360 } from './fake-mirroring360.ts';
import { startFakePhones } from './fake-phone.ts';
import type { FakePhone } from './fake-phone.ts';

const [program, screenshot] = process.argv.slice(2);
if (!program) {
  console.error('Usage: node test/smoke.ts <path of the app\'s program> [screenshot.png]');
  process.exit(1);
}
const PORT = 27199;
const AIRPLAY_PORT = 27900;
const UXPLAY_PORT = 27901;
const MIRRORING360_PORT = 27699;
const video = fileURLToPath(new URL('./media/phone.h264', import.meta.url));

let failed = false;
let app: ElectronApplication | undefined;
let page: Page | undefined;
let fakeMirroring: FakeMirroring360 | undefined;
let phone: FakePhone | undefined;
let dir: string | undefined;
const log: string[] = [];

const listening = (port: number) => new Promise<boolean>(done => {
  const socket = connect(port, '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); done(true); });
  socket.once('error', () => done(false));
});

async function until(what: string, seconds: number, test: () => Promise<unknown>) {
  const end = Date.now() + seconds * 1000;
  while (!(await test().catch(() => false))) {
    if (Date.now() > end) throw new Error(`${what} did not happen within ${seconds} s`);
    await sleep(200);
  }
}

// UxPlay is stopped before it starts again, so wait for it to go away first, if it is seen going.
async function restarted() {
  await until('UxPlay stopping', 5, async () => !(await listening(UXPLAY_PORT))).catch(() => {});
  await until(`UxPlay listening on ${UXPLAY_PORT}`, 20, () => listening(UXPLAY_PORT));
}

async function playing(selector: string) {
  const read = () => page!.locator(selector).evaluateAll(elements => elements.map(element => {
    const video = element as HTMLVideoElement;
    return { paused: video.paused, frames: video.getVideoPlaybackQuality().totalVideoFrames };
  }));
  await until(`${selector} playing`, 15, async () => {
    const before = await read();
    await sleep(500);
    const after = await read();
    return before.length > 0 && before.length === after.length && after.every((v, i) => !v.paused && v.frames > before[i]!.frames + 3);
  });
}

async function diagnose() {
  const shown: string[] = [];
  if (page) {
    shown.push(`.airplay-problem: ${JSON.stringify(await page.locator('.airplay-problem').allTextContents().catch(() => 'unreadable'))}`);
    shown.push(`#problem: ${JSON.stringify(await page.locator('#problem').textContent({ timeout: 1000 }).catch(() => 'unreadable'))}`);
  }
  shown.push('app output, last 40 lines:', ...log.slice(-40));
  for (const line of shown) console.log(`       ${line}`);
}

async function check(name: string, run: () => Promise<string | void>) {
  try {
    const note = await run();
    console.log(note ? `note ${name}: ${note}` : `ok   ${name}`);
  } catch (error) {
    failed = true;
    console.log(`BAD  ${name}: ${error instanceof Error ? error.message : String(error)}`);
    await diagnose();
  }
}

async function cleanup() {
  fakeMirroring?.stop();
  await phone?.dispose().catch(() => {});
  const old = app;
  app = undefined;
  if (old) await Promise.race([old.close(), sleep(10_000)]).catch(() => {});
  old?.process().kill();
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

async function main() {
  dir = await mkdtemp(join(tmpdir(), 'chill-smoke-'));

  // The app must use the UxPlay of the package, so a copy from the environment is left out.
  const { CHILL_UXPLAY: _, ...inherited } = process.env;
  await check('the window opens and shows the empty state', async () => {
    app = await _electron.launch({
      executablePath: resolve(program!),
      args: [`--user-data-dir=${dir}`, '--mute-audio'],
      env: {
        ...inherited, CHILL_PORT: String(PORT),
        CHILL_AIRPLAY_PORT: String(AIRPLAY_PORT), CHILL_MIRRORING360_PORT: String(MIRRORING360_PORT),
      },
    });
    for (const stream of [app.process().stdout, app.process().stderr]) {
      stream?.on('data', data => log.push(...String(data).split(/\r?\n/).filter(Boolean)));
    }
    page = await app.firstWindow();
    await page.locator('#empty').waitFor({ state: 'visible', timeout: 20_000 });
  });
  if (!page) return;
  const window = page;

  await check('the UxPlay inside the package runs', async () => {
    await until(`UxPlay listening on ${UXPLAY_PORT}`, 30, () => listening(UXPLAY_PORT));
    const shown = await window.locator('.airplay-problem').evaluateAll(elements => elements.filter(element => !(element as HTMLElement).hidden).length);
    if (shown) throw new Error('the page shows an AirPlay problem');
  });

  await check('the Wi-Fi name is advertised', async () => {
    const bonjour = new Bonjour();
    try {
      const found = await new Promise<boolean>(done => {
        const timer = setTimeout(() => done(false), 10_000);
        bonjour.find({ type: 'airplay' }, service => {
          if (service.name === 'Chill Mirroring' && service.port === UXPLAY_PORT) { clearTimeout(timer); done(true); }
        });
      });
      if (!found) return 'Chill Mirroring was not found as _airplay._tcp; this machine may block multicast';
    } finally {
      bonjour.destroy();
    }
  });

  const row = window.locator('#requests .request', { hasText: /Type \d{4} on your iPhone or iPad/ });
  async function askForCode() {
    const socket = connect(UXPLAY_PORT, '127.0.0.1');
    socket.setTimeout(5000, () => socket.destroy(new Error('no answer to pair-pin-start')));
    await once(socket, 'connect');
    socket.write('POST /pair-pin-start RTSP/1.0\r\nCSeq: 1\r\nContent-Length: 0\r\n\r\n');
    await once(socket, 'data').finally(() => socket.destroy());
    await row.waitFor({ state: 'visible', timeout: 10_000 });
  }
  await check('a code is shown, Cancel removes it, and asking again shows one', async () => {
    await askForCode();
    await row.getByRole('button', { name: /^Cancel code/ }).click();
    await row.waitFor({ state: 'detached', timeout: 5000 });
    await restarted();
    await askForCode();
    await row.getByRole('button', { name: /^Cancel code/ }).click();
    await restarted();
  });

  await check('Connect without asking restarts UxPlay, on and off', async () => {
    await window.locator('#add-button').click();
    const box = window.locator('#add-phone .auto-accept input');
    await box.check({ timeout: 10_000 });
    await restarted();
    await box.uncheck();
    await restarted();
    await window.locator('#add-phone .close').click();
  });

  await check('a Mirroring360 phone plays', async () => {
    fakeMirroring = await startFakeMirroring360({ port: MIRRORING360_PORT, name: 'Smoke Mirroring360', deviceId: '0xBC:ED:D8:40:B2:01', file: video });
    await window.getByRole('button', { name: 'Accept Smoke Mirroring360', exact: true }).click({ timeout: 10_000 });
    await playing('#grid .tile[aria-label="Smoke Mirroring360"] video');
  });

  await check('an Android phone plays next to it', async () => {
    [phone] = await startFakePhones({ count: 1, audio: false, names: ['Smoke Android'], port: PORT });
    await window.getByRole('button', { name: 'Accept Smoke Android', exact: true }).click({ timeout: 10_000 });
    const mine = `#grid .tile[data-device-id="${phone!.deviceId}"]`;
    await playing(`${mine} video`);
    const tiles = await window.locator('#grid .tile').count();
    if (tiles !== 2) throw new Error(`${tiles} tiles instead of 2`);
  });

  if (screenshot) await check('the screenshot is saved', async () => { await window.screenshot({ path: screenshot }); });

  await check('closing stops everything', async () => {
    fakeMirroring?.stop();
    await phone?.dispose();
    const started = Date.now();
    await app!.close();
    app = undefined;
    const seconds = (Date.now() - started) / 1000;
    if (seconds > 10) throw new Error(`app.close() took ${seconds.toFixed(1)} s`);
    await sleep(5000);
    for (const port of [UXPLAY_PORT, PORT, MIRRORING360_PORT]) {
      if (await listening(port)) throw new Error(`something still listens on ${port}`);
    }
  });
}

const limit = setTimeout(async () => {
  console.log('BAD  the 3 minute limit was reached');
  await diagnose();
  await cleanup();
  process.exit(1);
}, 180_000);

try {
  await main();
} catch (error) {
  failed = true;
  console.log(`BAD  ${error instanceof Error ? error.stack : String(error)}`);
} finally {
  clearTimeout(limit);
  await cleanup();
}
process.exit(failed ? 1 : 0);
