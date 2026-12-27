import { test as base, expect, _electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { startFakePhones } from '../fake-phone.ts';
import type { FakePhone } from '../fake-phone.ts';

const desktop = fileURLToPath(new URL('../../', import.meta.url));

async function reservePort(port = 0) {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No TCP address');
  return { port: address.port, close: () => new Promise<void>((resolve, reject) =>
    server.close(error => error ? reject(error) : resolve())) };
}

type Fixture = {
  port: number;
  launch(port?: number): Promise<Page>;
  closeApp(): Promise<void>;
  phones(count: number, audio?: boolean, names?: string[]): Promise<FakePhone[]>;
};

const test = base.extend<{ rig: Fixture }>({
  rig: async ({}, use) => {
    const dir = await mkdtemp(join(tmpdir(), 'chill-grid-'));
    const reservation = await reservePort();
    const port = reservation.port;
    await reservation.close();
    let app: ElectronApplication | undefined;
    const phones: FakePhone[] = [];
    async function closeApp() {
      if (!app) return;
      const old = app;
      app = undefined;
      await old.close();
    }
    try {
      await use({
        port,
        async launch(override = port) {
          app = await _electron.launch({
            cwd: desktop,
            args: ['.', `--user-data-dir=${dir}`, '--mute-audio'],
            env: { ...process.env, CHILL_PORT: String(override) },
          });
          const page = await app.firstWindow();
          await page.waitForURL(url => url.protocol === 'file:' && url.pathname.endsWith('/dist/index.html'));
          await page.waitForLoadState('domcontentloaded');
          return page;
        },
        closeApp,
        async phones(count, audio = false, names) {
          const added = await startFakePhones({ count, audio, names, port });
          phones.push(...added);
          return added;
        },
      });
    } finally {
      try { await Promise.allSettled(phones.map(phone => phone.dispose())); }
      finally {
        await closeApp();
        await rm(dir, { recursive: true, force: true });
      }
    }
  },
});

const tiles = (page: Page) => page.locator('#grid .tile');
const tile = (page: Page, phone: FakePhone) => page.locator(`#grid .tile[data-device-id="${phone.deviceId}"]`);
const request = (page: Page, name: string) => page.getByRole('button', { name: `Accept ${name}`, exact: true });

async function accept(page: Page, phone: FakePhone) {
  await request(page, phone.name).first().click();
  await expect(tile(page, phone)).toBeVisible();
}
async function add(page: Page, rig: Fixture, count: number, audio = false) {
  const all: FakePhone[] = [];
  // The server allows at most three simultaneous waiting requests.
  for (let i = 0; i < count; i += 3) {
    const names = Array.from({ length: Math.min(3, count - i) }, (_, n) => `Phone ${i + n + 1}`);
    const batch = await rig.phones(names.length, audio, names);
    for (const phone of batch) await accept(page, phone);
    all.push(...batch);
  }
  return all;
}
async function layout(page: Page, name: 'Standard' | 'Side by side' | 'One big') {
  await page.getByRole('button', { name: 'Choose grid layout' }).click();
  await page.getByRole('menuitemradio', { name, exact: true }).click();
}
async function order(page: Page) {
  return tiles(page).evaluateAll(elements => elements.map(element => element.getAttribute('data-device-id')));
}
async function playing(page: Page) {
  await expect.poll(async () => page.locator('#grid video').evaluateAll(async elements => {
    if (!elements.length) return false;
    return (await Promise.all(elements.map(element => {
      const video = element as HTMLVideoElement;
      const before = video.currentTime;
      return new Promise<boolean>(resolve => {
        const timer = setTimeout(() => {
          video.cancelVideoFrameCallback(callback);
          resolve(false);
        }, 1000);
        const callback = video.requestVideoFrameCallback(() => {
          clearTimeout(timer);
          resolve(!video.paused && video.currentTime > before);
        });
      });
    }))).every(Boolean);
  }), { timeout: 12_000 }).toBe(true);
}
async function rememberVideos(page: Page) {
  await page.evaluate(() => {
    const videos = [...document.querySelectorAll<HTMLVideoElement>('#grid video')];
    Object.assign(window, { rememberedVideos: videos.map(video => ({ video, time: video.currentTime })) });
  });
}
async function sameVideos(page: Page) {
  await playing(page);
  expect(await page.evaluate(() => {
    const saved = (window as unknown as { rememberedVideos: { video: HTMLVideoElement; time: number }[] }).rememberedVideos;
    return saved.length === document.querySelectorAll('#grid video').length &&
      saved.every(({ video, time }) => document.querySelector('#grid')!.contains(video) && video.currentTime > time);
  })).toBe(true);
}

test('an empty grid shows the Android steps and this computer\'s address', async ({ rig }) => {
  const page = await rig.launch();
  const empty = page.locator('#empty');
  await expect(empty).toContainText('Android: Install the app from its APK, open it, and pick this computer.');
  const addresses = Object.values(networkInterfaces()).flatMap(entries => entries ?? [])
    .filter(entry => entry.family === 'IPv4' && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address))
    .map(entry => entry.address);
  const text = await empty.innerText();
  expect(addresses.some(address => text.includes(address))).toBe(true);
  await expect(page.locator('body')).not.toContainText('iPhone');
  await page.getByRole('button', { name: 'Add phone' }).click();
  await expect(page.locator('#add-phone')).toBeVisible();
  await expect(page.locator('#add-phone')).toContainText('Android:');
});

test('Forget all phones makes a known phone ask for permission again', async ({ rig }) => {
  const page = await rig.launch();
  const [phone] = await add(page, rig, 1);
  await phone!.stop();
  await expect(tiles(page)).toHaveCount(0);
  await phone!.reconnect();
  await expect(tile(page, phone!)).toBeVisible();
  await phone!.stop();
  await expect(tiles(page)).toHaveCount(0);
  await page.getByRole('button', { name: /Forget all/ }).click();
  await phone!.reconnect();
  await expect(request(page, phone!.name)).toBeVisible();
  await expect(tiles(page)).toHaveCount(0);
});

test('Accept shows the phone; Decline does not', async ({ rig }) => {
  const page = await rig.launch();
  const [yes, no] = await rig.phones(2);
  await expect(tiles(page)).toHaveCount(0);
  await accept(page, yes!);
  await page.getByRole('button', { name: `Decline ${no!.name}` }).click();
  await expect(page.locator('#requests .request')).toHaveCount(0);
  await expect(tiles(page)).toHaveCount(1);
  await playing(page);
});

test('9 phones form 3 rows of 3; 7 form 3, 3 and 1 across the full width', async ({ rig }) => {
  const page = await rig.launch();
  const phones = await add(page, rig, 9);
  const rows = page.locator('#grid > .row');
  const counts = () => rows.evaluateAll(elements => elements.map(row => row.children.length));
  await expect.poll(counts).toEqual([3, 3, 3]);
  await playing(page);
  await phones[8]!.stop();
  await phones[7]!.stop();
  await expect.poll(counts).toEqual([3, 3, 1]);
  const widths = await rows.evaluateAll(elements => elements.map(row => row.getBoundingClientRect().width));
  const last = await rows.last().locator('.tile').boundingBox();
  expect(last!.width).toBeCloseTo(widths[0]!, 0);
  await playing(page);
});

test('switching layout and dragging one tile onto another keeps every video playing', async ({ rig }) => {
  const page = await rig.launch();
  const phones = await add(page, rig, 3);
  await playing(page);
  await rememberVideos(page);
  await layout(page, 'Side by side');
  await expect(page.locator('#grid')).toHaveAttribute('data-layout', 'side');
  await sameVideos(page);
  await layout(page, 'One big');
  await expect(page.locator('#grid')).toHaveAttribute('data-layout', 'big');
  await sameVideos(page);
  await tile(page, phones[0]!).dragTo(tile(page, phones[1]!));
  await expect.poll(() => order(page)).toEqual([phones[1]!.deviceId, phones[0]!.deviceId, phones[2]!.deviceId]);
  await sameVideos(page);
  await layout(page, 'Standard');
  await sameVideos(page);
});

test('Ctrl+ArrowRight swaps the focused tile with the next', async ({ rig }) => {
  const page = await rig.launch();
  const phones = await add(page, rig, 3);
  await tile(page, phones[0]!).focus();
  await page.keyboard.press('Control+ArrowRight');
  await expect.poll(() => order(page)).toEqual([phones[1]!.deviceId, phones[0]!.deviceId, phones[2]!.deviceId]);
});

test('order and layout survive a restart, and a returning phone takes its old place', async ({ rig }) => {
  let page = await rig.launch();
  const phones = await add(page, rig, 3);
  await tile(page, phones[0]!).focus();
  await page.keyboard.press('Control+ArrowRight');
  await layout(page, 'Side by side');
  const expected = [phones[1]!.deviceId, phones[0]!.deviceId, phones[2]!.deviceId];
  await expect.poll(() => order(page)).toEqual(expected);
  await rig.closeApp();
  page = await rig.launch();
  await expect(page.locator('#grid')).toHaveAttribute('data-layout', 'side');
  await phones[2]!.reconnect();
  await expect(tiles(page)).toHaveCount(1);
  await phones[0]!.reconnect();
  await expect.poll(() => order(page)).toEqual(expected.slice(1));
  await phones[1]!.reconnect();
  await expect.poll(() => order(page)).toEqual(expected);
  await playing(page);
});

test('the sound button mutes one phone only, and says "no sound" when the phone shares none', async ({ rig }) => {
  const page = await rig.launch();
  const [a, b] = await add(page, rig, 2, true);
  const [silent] = await rig.phones(1, false, ['Silent']);
  await accept(page, silent!);
  await playing(page);
  const muted = (phone: FakePhone) => tile(page, phone).locator('video').evaluate(video => (video as HTMLVideoElement).muted);
  expect(await muted(a!)).toBe(false);
  expect(await muted(b!)).toBe(false);
  await tile(page, a!).hover();
  await tile(page, a!).getByRole('button', { name: `Mute ${a!.name}` }).click();
  await expect.poll(() => muted(a!)).toBe(true);
  expect(await muted(b!)).toBe(false);
  await tile(page, a!).getByRole('button', { name: `Unmute ${a!.name}` }).click();
  await expect.poll(() => muted(a!)).toBe(false);
  await expect(tile(page, silent!).getByRole('button', { name: 'No sound from Silent' })).toBeDisabled();
});

test('two phones with the same name both appear; X on one leaves the other', async ({ rig }) => {
  const page = await rig.launch();
  const phones = await rig.phones(2, false, ['Twin', 'Twin']);
  await expect(page.locator('#requests .request')).toHaveCount(2);
  await request(page, 'Twin').first().click();
  await request(page, 'Twin').click();
  await expect(tiles(page)).toHaveCount(2);
  for (const phone of phones) await expect(tile(page, phone)).toBeVisible();
  await tile(page, phones[0]!).hover();
  await tile(page, phones[0]!).getByRole('button', { name: 'Disconnect Twin' }).click();
  await expect(tile(page, phones[0]!)).toHaveCount(0);
  await expect(tile(page, phones[1]!)).toBeVisible();
});

test('a lost phone shows "Reconnecting", then leaves after 10 seconds; one that returns keeps its tile', async ({ rig }) => {
  const page = await rig.launch();
  const [a, b] = await add(page, rig, 2);
  await playing(page);
  await rememberVideos(page);
  await b!.dropNetwork();
  await expect(tile(page, b!)).toHaveClass(/reconnecting/);
  await expect(tile(page, b!)).toContainText('Reconnecting');
  await b!.reconnect();
  await expect(tile(page, b!)).not.toHaveClass(/reconnecting/);
  await sameVideos(page);
  await a!.dropNetwork();
  await expect(tile(page, a!)).toContainText('Reconnecting');
  // It must survive most of the grace period, then disappear around ten seconds.
  await page.waitForTimeout(8_000);
  await expect(tile(page, a!)).toHaveClass(/reconnecting/);
  await expect(tile(page, a!)).toHaveCount(0, { timeout: 4_000 });
  await expect(tile(page, b!)).toBeVisible();
});

test('if port 47100 is taken, the window says so', async ({ rig }) => {
  const occupied = await reservePort(47100);
  try {
    const page = await rig.launch(47100);
    await expect(page.locator('#problem')).toHaveText('Port 47100 is already in use. Close the other app using it and restart.');
    await expect(page.locator('#problem')).toBeVisible();
  } finally {
    await rig.closeApp();
    await occupied.close();
  }
});
