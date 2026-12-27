import { test as base, expect, _electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { startFakePhones } from '../fake-phone.ts';
import type { FakePhone } from '../fake-phone.ts';

export { expect };

const desktop = fileURLToPath(new URL('../../', import.meta.url));

export async function reservePort(port: number) {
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

export type Fixture = {
  port: number;
  launch(port?: number, extraArgs?: string[]): Promise<Page>;
  app(): ElectronApplication;
  closeApp(): Promise<void>;
  phones(count: number, audio?: boolean, names?: string[], audioTrack?: boolean): Promise<FakePhone[]>;
};

export const test = base.extend<{ rig: Fixture }>({
  rig: async ({}, use, info) => {
    const dir = await mkdtemp(join(tmpdir(), 'chill-grid-'));
    // One port per worker, below the range the system hands out, so nothing else can take it in between.
    const port = 27200 + info.parallelIndex;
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
        async launch(override = port, extraArgs = []) {
          app = await _electron.launch({
            cwd: desktop,
            args: ['.', `--user-data-dir=${dir}`, '--mute-audio', ...extraArgs],
            env: { ...process.env, CHILL_PORT: String(override) },
          });
          const page = await app.firstWindow();
          await page.waitForURL(url => url.protocol === 'file:' && url.pathname.endsWith('/dist/index.html'));
          await page.waitForLoadState('domcontentloaded');
          return page;
        },
        app() {
          if (!app) throw new Error('The app is not running');
          return app;
        },
        closeApp,
        async phones(count, audio = false, names, audioTrack) {
          const added = await startFakePhones({ count, audio, names, port, audioTrack });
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

export const tiles = (page: Page) => page.locator('#grid .tile');
export const tile = (page: Page, phone: FakePhone) => page.locator(`#grid .tile[data-device-id="${phone.deviceId}"]`);
export const request = (page: Page, name: string) => page.getByRole('button', { name: `Accept ${name}`, exact: true });

export async function accept(page: Page, phone: FakePhone) {
  await request(page, phone.name).first().click();
  await expect(tile(page, phone)).toBeVisible();
}
export async function add(page: Page, rig: Fixture, count: number, audio = false) {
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
export async function layout(page: Page, name: 'Standard' | 'Side by side' | 'One big') {
  await page.getByRole('button', { name: 'Choose grid layout' }).click();
  await page.getByRole('menuitemradio', { name, exact: true }).click();
}
export async function order(page: Page) {
  return tiles(page).evaluateAll(elements => elements.map(element => element.getAttribute('data-device-id')));
}
// `videos` picks which videos to check: the grid's by default, or a pop-out window's.
// Frames are counted instead of using requestVideoFrameCallback: Chromium stops calling it for a
// video whose first request came from a window that has since closed.
export async function playing(page: Page, videos = '#grid video') {
  const read = () => page.locator(videos).evaluateAll(elements => elements.map(element => {
    const video = element as HTMLVideoElement;
    return { paused: video.paused, time: video.currentTime, frames: video.getVideoPlaybackQuality().totalVideoFrames };
  }));
  await expect.poll(async () => {
    const before = await read();
    await page.waitForTimeout(500);
    const after = await read();
    return before.length > 0 && before.length === after.length && after.every((video, i) =>
      !video.paused && video.time > before[i]!.time && video.frames > before[i]!.frames + 3);
  }, { timeout: 12_000 }).toBe(true);
}
export async function rememberVideos(page: Page) {
  await page.evaluate(() => {
    const videos = [...document.querySelectorAll<HTMLVideoElement>('#grid video')];
    Object.assign(window, { rememberedVideos: videos.map(video => ({ video, time: video.currentTime })) });
  });
}
// Chromium restarts a video's clock when it changes windows or its phone reconnects; moves in the grid must not.
export async function sameVideos(page: Page, clockKept = true) {
  await playing(page);
  expect(await page.evaluate(clockKept => {
    const saved = (window as unknown as { rememberedVideos: { video: HTMLVideoElement; time: number }[] }).rememberedVideos;
    return saved.length === document.querySelectorAll('#grid video').length &&
      saved.every(({ video, time }) => document.querySelector('#grid')!.contains(video) && (!clockKept || video.currentTime > time));
  }, clockKept)).toBe(true);
}
