import type { Page } from '@playwright/test';
import { startFakeMirroring360 } from '../fake-mirroring360.ts';
import type { FakeMirroring360 } from '../fake-mirroring360.ts';
import { add, expect, playing, request, test, tile, tiles } from './rig.ts';
import type { Fixture } from './rig.ts';

const LABEL = 'Connect without asking';
const started: FakeMirroring360[] = [];

test.afterEach(() => {
  for (const phone of started.splice(0)) phone.stop();
});

const dialogBox = (page: Page) => page.locator('#add-phone').getByRole('checkbox', { name: LABEL });
const emptyBox = (page: Page) => page.locator('#empty').getByRole('checkbox', { name: LABEL });

async function setSwitch(page: Page, on: boolean) {
  await page.getByRole('button', { name: 'Add phone' }).click();
  await dialogBox(page).setChecked(on);
  await page.getByRole('button', { name: 'Close' }).click();
}

async function mirroring360(rig: Fixture, name: string) {
  const fake = await startFakeMirroring360({ port: rig.mirroring360Port, name, deviceId: '0xBC:ED:D8:40:B2:01' });
  started.push(fake);
  return fake;
}

test('phones get in without an Accept row while it is on, and it starts off', async ({ rig }) => {
  const page = await rig.launch();
  await expect(emptyBox(page)).not.toBeChecked();
  await page.getByRole('button', { name: 'Add phone' }).click();
  await expect(dialogBox(page)).not.toBeChecked();
  await dialogBox(page).check();
  await expect(emptyBox(page)).toBeChecked();
  await expect(dialogBox(page)).toHaveAccessibleDescription(/Anyone on your Wi-Fi/);
  await page.getByRole('button', { name: 'Close' }).click();
  await page.evaluate(() => {
    Object.assign(window, { sawRequest: false });
    new MutationObserver(() => Object.assign(window, { sawRequest: true }))
      .observe(document.getElementById('requests')!, { childList: true, subtree: true });
  });
  const [android] = await rig.phones(1, false, ['Android']);
  await expect(tile(page, android!)).toBeVisible();
  await mirroring360(rig, 'Infinix');
  await expect(page.locator('#grid .tile[aria-label="Infinix"]')).toBeVisible();
  await expect(tiles(page)).toHaveCount(2);
  await playing(page);
  expect(await page.evaluate(() => (window as unknown as { sawRequest: boolean }).sawRequest)).toBe(false);
});

test('it is still on after the app is started again', async ({ rig }) => {
  let page = await rig.launch();
  await setSwitch(page, true);
  await rig.closeApp();
  page = await rig.launch();
  await expect(emptyBox(page)).toBeChecked();
  await page.getByRole('button', { name: 'Add phone' }).click();
  await expect(dialogBox(page)).toBeChecked();
});

test('after switching off, a phone that got in on it asks again, and one accepted by hand does not', async ({ rig }) => {
  const page = await rig.launch();
  const [old] = await add(page, rig, 1);
  await setSwitch(page, true);
  const [fresh] = await rig.phones(1, false, ['Fresh']);
  await expect(tile(page, fresh!)).toBeVisible();
  await setSwitch(page, false);
  await old!.stop();
  await fresh!.stop();
  await expect(tiles(page)).toHaveCount(0);
  await fresh!.reconnect();
  await expect(request(page, 'Fresh')).toBeVisible();
  await old!.reconnect();
  await expect(tile(page, old!)).toBeVisible();
  await expect(request(page, old!.name)).toHaveCount(0);
});
