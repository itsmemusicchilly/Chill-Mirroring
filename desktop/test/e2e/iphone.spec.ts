import type { Page } from '@playwright/test';
import { add, expect, order, playing, rememberVideos, sameVideos, test, tiles } from './rig.ts';

// An iPhone's ID is made inside the app, so its tile is found by its name.
const iphoneTile = (page: Page, name: string) => page.locator(`#grid .tile[aria-label="${name}"]`);
const start = (mac: string, name: string) => `start AA:BB:CC:DD:EE:${mac} ${name}`;

test('an iPhone shows its code, then its screen, with sound', async ({ rig }) => {
  const page = await rig.launch();
  await rig.iphone(0, 'code 1234');
  const row = page.locator('#requests [role="alert"]');
  await expect(row).toContainText('Type 1234 on your iPhone or iPad');
  await expect(row.getByRole('button', { name: 'Cancel code 1234' })).toBeVisible();

  await rig.iphone(0, start('01', 'My iPad'));
  await expect(iphoneTile(page, 'My iPad')).toBeVisible();
  await expect(row).toHaveCount(0);
  await playing(page);
  const video = iphoneTile(page, 'My iPad').locator('video');
  await expect.poll(() => video.evaluate(element =>
    ((element as HTMLVideoElement).srcObject as MediaStream).getAudioTracks().length)).toBe(1);
  await expect(video).toHaveJSProperty('muted', false);
  await iphoneTile(page, 'My iPad').hover();
  await iphoneTile(page, 'My iPad').getByRole('button', { name: 'Mute My iPad' }).click();
  await expect(video).toHaveJSProperty('muted', true);
});

test('Cancel removes a code', async ({ rig }) => {
  const page = await rig.launch();
  await rig.iphone(0, 'code 4321');
  await page.getByRole('button', { name: 'Cancel code 4321' }).click();
  await expect(page.locator('#requests [role="alert"]')).toHaveCount(0);
});

test('an iPhone and an Android phone share the grid and can swap places', async ({ rig }) => {
  const page = await rig.launch();
  const [android] = await add(page, rig, 1);
  await rig.iphone(0, start('02', 'My iPhone'));
  await expect(iphoneTile(page, 'My iPhone')).toBeVisible();
  await playing(page);
  const iphoneId = (await iphoneTile(page, 'My iPhone').getAttribute('data-device-id'))!;
  expect(await order(page)).toEqual([android!.deviceId, iphoneId]);
  await rememberVideos(page);

  await page.locator(`#grid .tile[data-device-id="${android!.deviceId}"]`).focus();
  await page.keyboard.press('Control+ArrowRight');
  await expect.poll(() => order(page)).toEqual([iphoneId, android!.deviceId]);
  await sameVideos(page);
});

test('two iPhones play at the same time', async ({ rig }) => {
  const page = await rig.launch();
  await rig.iphone(0, start('03', 'First iPad'));
  await expect(iphoneTile(page, 'First iPad')).toBeVisible();
  // The first copy is taken, so the second iPhone picks the spare one.
  await rig.iphone(1, start('04', 'Second iPhone'));
  await expect(iphoneTile(page, 'Second iPhone')).toBeVisible();
  await expect(tiles(page)).toHaveCount(2);
  await playing(page);
});

test('X removes the iPhone and it can come back', async ({ rig }) => {
  const page = await rig.launch();
  await rig.iphone(0, start('05', 'My iPad'));
  const mine = iphoneTile(page, 'My iPad');
  await expect(mine).toBeVisible();
  await mine.hover();
  await mine.getByRole('button', { name: 'Disconnect My iPad' }).click();
  await expect(mine).toHaveCount(0);

  // The first name is free again, so that is where it comes back.
  await rig.iphone(0, start('05', 'My iPad'));
  await expect(mine).toBeVisible();
  await playing(page);
});

test('the tile goes away when mirroring stops, without "Reconnecting"', async ({ rig }) => {
  const page = await rig.launch();
  await rig.iphone(0, start('06', 'My iPad'));
  await expect(iphoneTile(page, 'My iPad')).toBeVisible();
  await playing(page);
  await page.evaluate(() => {
    const seen = { reconnecting: false };
    Object.assign(window, { seen });
    new MutationObserver(() => {
      if (document.querySelector('#grid')!.textContent!.includes('Reconnecting')) seen.reconnecting = true;
    }).observe(document.querySelector('#grid')!, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await rig.iphone(0, 'stop');
  await expect(iphoneTile(page, 'My iPad')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { seen: { reconnecting: boolean } }).seen.reconnecting)).toBe(false);
});

test('an iPhone pops out and comes back, still playing', async ({ rig }) => {
  const page = await rig.launch();
  const app = rig.app();
  await rig.iphone(0, start('07', 'My iPad'));
  const mine = iphoneTile(page, 'My iPad');
  await expect(mine).toBeVisible();
  await playing(page);
  await mine.hover();
  await mine.getByRole('button', { name: 'Pop out My iPad' }).click();
  await expect(mine).toHaveCount(0);
  let popup: Page | undefined;
  await expect.poll(async () => {
    for (const window of app.windows()) {
      if (await window.title().catch(() => '') === 'My iPad — Chill Mirroring') popup = window;
    }
    return popup !== undefined;
  }).toBe(true);
  await playing(popup!, 'video');

  await page.getByRole('button', { name: 'Bring My iPad back to grid' }).click();
  await expect(mine).toBeVisible();
  await playing(page);
});

test('Add phone names the copy to pick', async ({ rig }) => {
  const page = await rig.launch();
  await expect(page.locator('#empty .airplay-name')).toHaveText('Chill Mirroring');
  await rig.iphone(0, start('08', 'My iPad'));
  await expect(iphoneTile(page, 'My iPad')).toBeVisible();
  await page.getByRole('button', { name: 'Add phone' }).click();
  await expect(page.locator('#add-phone .airplay-name')).toHaveText('Chill Mirroring 2');
});

test('if iPhone support can\'t start, Add phone says why and Android still works', async ({ rig }) => {
  const page = await rig.launch(undefined, [], { CHILL_UXPLAY: '/nonexistent' });
  await page.getByRole('button', { name: 'Add phone' }).click();
  const problem = page.locator('#add-phone .airplay-problem');
  await expect(problem).toBeVisible();
  await expect(problem).toContainText('iPhone mirroring couldn\'t start (');
  await expect(problem).toContainText('). Android phones still work.');
  await add(page, rig, 1);
  await playing(page);
});

test('an iPhone\'s picture has no lasting delay', async ({ rig }) => {
  const page = await rig.launch();
  await rig.iphone(0, start('09', 'My iPad'));
  await expect(iphoneTile(page, 'My iPad')).toBeVisible();
  await playing(page);
  // How long each picture waits in the app between arriving and being shown, over 3 seconds.
  const waits = await page.evaluate(() => new Promise<number[]>(resolve => {
    const video = document.querySelector<HTMLVideoElement>('#grid video')!, waits: number[] = [], end = performance.now() + 3000;
    const next = (now: number, { receiveTime }: VideoFrameCallbackMetadata) => {
      waits.push(now - receiveTime!);
      if (now > end) resolve(waits);
      else video.requestVideoFrameCallback(next);
    };
    video.requestVideoFrameCallback(next);
  }));
  expect(waits.sort((a, b) => a - b)[Math.floor(waits.length / 2)]).toBeLessThan(80);
});
