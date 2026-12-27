import type { ElectronApplication, Page } from '@playwright/test';
import type { FakePhone } from '../fake-phone.ts';
import { add, expect, order, playing, rememberVideos, request, sameVideos, test, tile, tiles } from './rig.ts';

const titleOf = (phone: FakePhone) => `${phone.name} — Chill Mirroring`;
const slots = (page: Page) => page.locator('#grid .slot');
const openWindows = (app: ElectronApplication, main: Page) => app.windows().filter(window => window !== main && !window.isClosed());
const places = (page: Page) => page.locator('#grid .tile, #grid .slot')
  .evaluateAll(elements => elements.map(element => element.getAttribute('data-device-id')));
const background = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate(element => getComputedStyle(element).backgroundColor);

async function windowOf(app: ElectronApplication, phone: FakePhone) {
  let found: Page | undefined;
  await expect.poll(async () => {
    for (const window of app.windows()) {
      if (await window.title().catch(() => '') === titleOf(phone)) found = window;
    }
    return found !== undefined;
  }).toBe(true);
  return found!;
}

// Closes it the way the window's own close button does.
async function closeWindow(app: ElectronApplication, phone: FakePhone) {
  await app.evaluate(({ BrowserWindow }, title) => {
    BrowserWindow.getAllWindows().find(window => window.getTitle() === title)?.close();
  }, titleOf(phone));
}

const viewButton = (page: Page, name: 'Grid view' | 'Windows view') => page.getByRole('button', { name });

test('popping out keeps the video playing, and closing the window returns the tile to its place', async ({ rig }) => {
  const page = await rig.launch();
  const app = rig.app();
  const [a, b, c] = await add(page, rig, 3, true);
  await playing(page);
  await rememberVideos(page);

  await tile(page, b!).hover();
  await tile(page, b!).getByRole('button', { name: `Mute ${b!.name}` }).click();
  await tile(page, b!).getByRole('button', { name: `Pop out ${b!.name}` }).click();
  const popup = await windowOf(app, b!);

  await expect(tile(page, b!)).toHaveCount(0);
  const slot = page.locator(`#grid .slot[data-device-id="${b!.deviceId}"]`);
  await expect(slot).toContainText(b!.name);
  await expect(slot).toContainText('Showing in its own window');
  await expect(slot.getByRole('button', { name: `Bring ${b!.name} back to grid` })).toHaveText('Bring back');

  // Same element, same stream, same mute choice.
  await playing(popup, 'video');
  await playing(page);
  expect(await page.evaluate(() => {
    const saved = (window as unknown as { rememberedVideos: { video: HTMLVideoElement; time: number }[] }).rememberedVideos;
    const moved = saved[1]!;
    return moved.video.ownerDocument !== document;
  })).toBe(true);
  await expect(popup.locator('video')).toHaveCount(1);
  expect(await popup.locator('video').evaluate(video => (video as HTMLVideoElement).muted)).toBe(true);
  await expect(popup.getByRole('button', { name: `Unmute ${b!.name}` })).toBeVisible();

  // The window has the app's styling, and none of the app's powers.
  const topBar = await background(page, '.topbar');
  expect(topBar).not.toBe('rgba(0, 0, 0, 0)');
  await expect.poll(() => background(popup, '.tile-head')).toBe(topBar);
  expect(await popup.evaluate(() => 'chill' in window)).toBe(false);

  // The slot keeps its place when the tiles around it are swapped.
  await tile(page, a!).focus();
  await page.keyboard.press('Control+ArrowRight');
  await expect.poll(() => places(page)).toEqual([c!.deviceId, b!.deviceId, a!.deviceId]);

  await closeWindow(app, b!);
  await expect(tile(page, b!)).toBeVisible();
  await expect(slots(page)).toHaveCount(0);
  expect(await order(page)).toEqual([c!.deviceId, b!.deviceId, a!.deviceId]);
  await expect(tile(page, b!)).toBeFocused();
  await expect.poll(() => openWindows(app, page).length).toBe(0);
  await sameVideos(page, false);

  await tile(page, b!).hover();
  await tile(page, b!).getByRole('button', { name: `Pop out ${b!.name}` }).click();
  await windowOf(app, b!);
  await page.getByRole('button', { name: `Bring ${b!.name} back to grid` }).click();
  await expect(tile(page, b!)).toBeFocused();
  await expect.poll(() => openWindows(app, page).length).toBe(0);
  await sameVideos(page, false);
});

test('Windows view opens one window per phone, a new phone gets its own, and Grid brings all back', async ({ rig }) => {
  const page = await rig.launch();
  const app = rig.app();
  const [a, b] = await add(page, rig, 2);
  await viewButton(page, 'Windows view').click();
  await expect(viewButton(page, 'Windows view')).toHaveAttribute('aria-pressed', 'true');
  const windowA = await windowOf(app, a!);
  const windowB = await windowOf(app, b!);
  await expect(tiles(page)).toHaveCount(0);
  await expect(slots(page)).toHaveCount(2);
  await playing(windowA, 'video');
  await playing(windowB, 'video');

  const [c] = await rig.phones(1, false, ['Phone 3']);
  await request(page, c!.name).click();
  const windowC = await windowOf(app, c!);
  await playing(windowC, 'video');
  await expect(slots(page)).toHaveCount(3);

  // Closing one window returns only that phone.
  await closeWindow(app, a!);
  await expect(tile(page, a!)).toBeVisible();
  await expect(slots(page)).toHaveCount(2);
  expect(openWindows(app, page)).toHaveLength(2);
  await playing(windowB, 'video');
  await playing(windowC, 'video');

  await viewButton(page, 'Grid view').click();
  await expect(tiles(page)).toHaveCount(3);
  await expect(slots(page)).toHaveCount(0);
  expect(await order(page)).toEqual([a!.deviceId, b!.deviceId, c!.deviceId]);
  await expect.poll(() => openWindows(app, page).length).toBe(0);
  await playing(page);
});

test('Windows view is remembered, so a returning phone gets its own window after a restart', async ({ rig }) => {
  let page = await rig.launch();
  const [phone] = await add(page, rig, 1);
  await viewButton(page, 'Windows view').click();
  await windowOf(rig.app(), phone!);
  await rig.closeApp();
  page = await rig.launch();
  await expect(viewButton(page, 'Windows view')).toHaveAttribute('aria-pressed', 'true');
  await phone!.reconnect();
  const window = await windowOf(rig.app(), phone!);
  await playing(window, 'video');
  await expect(tiles(page)).toHaveCount(0);
});

test('a phone that drops while popped out has its window closed after 10 seconds; the others keep playing in order', async ({ rig }) => {
  test.setTimeout(60_000);
  const page = await rig.launch();
  const app = rig.app();
  const [a, b, c] = await add(page, rig, 3);
  await viewButton(page, 'Windows view').click();
  const windowA = await windowOf(app, a!);
  const windowB = await windowOf(app, b!);
  const windowC = await windowOf(app, c!);
  await playing(windowB, 'video');

  await b!.dropNetwork();
  await expect(windowB.locator('.tile')).toContainText('Reconnecting');
  // It must survive most of the grace period, then close around ten seconds.
  await page.waitForTimeout(8_000);
  expect(windowB.isClosed()).toBe(false);
  await expect.poll(() => windowB.isClosed(), { timeout: 4_000 }).toBe(true);
  await expect(slots(page)).toHaveCount(2);
  await playing(windowA, 'video');
  await playing(windowC, 'video');

  await viewButton(page, 'Grid view').click();
  await expect(tiles(page)).toHaveCount(2);
  expect(await order(page)).toEqual([a!.deviceId, c!.deviceId]);
  await playing(page);
});

test('closing the main window closes everything', async ({ rig }) => {
  const page = await rig.launch();
  const app = rig.app();
  const [a, b] = await add(page, rig, 2);
  await viewButton(page, 'Windows view').click();
  const windowA = await windowOf(app, a!);
  const windowB = await windowOf(app, b!);
  const closed = Promise.all([windowA.waitForEvent('close'), windowB.waitForEvent('close'), app.waitForEvent('close')]);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/dist/index.html'))?.close();
  });
  await closed;
});

test('F11 switches full screen on and off, for the main window and for a phone in its own', async ({ rig }) => {
  const page = await rig.launch();
  const app = rig.app();
  const [a, b] = await add(page, rig, 2);
  const full = (title: string) => app.evaluate(({ BrowserWindow }, title) =>
    BrowserWindow.getAllWindows().find(window => window.getTitle() === title)!.isFullScreen(), title);
  // Playwright's own keyboard skips the step where the app listens for the key.
  const f11 = (title: string) => app.evaluate(({ BrowserWindow }, title) => {
    const { webContents } = BrowserWindow.getAllWindows().find(window => window.getTitle() === title)!;
    webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F11' });
    webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F11' });
  }, title);
  const bar = page.locator('.topbar');

  await f11('Chill Mirroring');
  await expect.poll(() => full('Chill Mirroring')).toBe(true);
  await expect(bar).toBeHidden();
  await expect(tile(page, a!)).toBeVisible();
  await f11('Chill Mirroring');
  await expect.poll(() => full('Chill Mirroring')).toBe(false);
  await expect(bar).toBeVisible();

  await tile(page, b!).hover();
  await tile(page, b!).getByRole('button', { name: `Pop out ${b!.name}` }).click();
  await windowOf(app, b!);
  await f11(titleOf(b!));
  await expect.poll(() => full(titleOf(b!))).toBe(true);
  expect(await full('Chill Mirroring')).toBe(false);
  await f11(titleOf(b!));
  await expect.poll(() => full(titleOf(b!))).toBe(false);
});
