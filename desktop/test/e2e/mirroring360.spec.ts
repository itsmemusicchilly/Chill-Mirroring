import type { Page } from '@playwright/test';
import { startFakeMirroring360 } from '../fake-mirroring360.ts';
import type { FakeMirroring360 } from '../fake-mirroring360.ts';
import { add, expect, playing, request, test, tiles } from './rig.ts';
import type { Fixture } from './rig.ts';

// The page names this phone by an ID made inside the app, so its tile is found by name.
const phoneTile = (page: Page, name: string) => page.locator(`#grid .tile[aria-label="${name}"]`);
const started: FakeMirroring360[] = [];
let count = 0;

test.afterEach(() => {
  for (const phone of started.splice(0)) phone.stop();
});

async function phone(rig: Fixture, name: string) {
  const fake = await startFakeMirroring360({
    port: rig.mirroring360Port, name, deviceId: `0xBC:ED:D8:40:B2:${(count++ % 256).toString(16).padStart(2, '0').toUpperCase()}`,
  });
  started.push(fake);
  return fake;
}

test('Accept shows a tile that plays, and says it has no sound', async ({ rig }) => {
  const page = await rig.launch();
  await phone(rig, 'Infinix');
  await expect(tiles(page)).toHaveCount(0);
  await request(page, 'Infinix').click();
  await expect(phoneTile(page, 'Infinix')).toBeVisible();
  await expect(phoneTile(page, 'Infinix').getByRole('button', { name: 'No sound from Infinix' })).toBeDisabled();
  await playing(page);
});

test('Decline shows no tile and closes the connection', async ({ rig }) => {
  const page = await rig.launch();
  const fake = await phone(rig, 'Infinix');
  await page.getByRole('button', { name: 'Decline Infinix' }).click();
  await fake.closed;
  await expect(request(page, 'Infinix')).toHaveCount(0);
  await expect(tiles(page)).toHaveCount(0);
});

test('disconnecting from the tile ends it', async ({ rig }) => {
  const page = await rig.launch();
  const fake = await phone(rig, 'Infinix');
  await request(page, 'Infinix').click();
  const mine = phoneTile(page, 'Infinix');
  await expect(mine).toBeVisible();
  await mine.hover();
  await mine.getByRole('button', { name: 'Disconnect Infinix' }).click();
  await expect(mine).toHaveCount(0);
  await fake.closed;
});

test('the tile goes away when the phone stops', async ({ rig }) => {
  const page = await rig.launch();
  const fake = await phone(rig, 'Infinix');
  await request(page, 'Infinix').click();
  await expect(phoneTile(page, 'Infinix')).toBeVisible();
  await playing(page);
  fake.stop();
  await expect(phoneTile(page, 'Infinix')).toHaveCount(0);
});

test('it plays next to an Android phone and an iPhone', async ({ rig }) => {
  const page = await rig.launch();
  await add(page, rig, 1);
  await rig.iphone(0, 'start AA:BB:CC:DD:EE:20 My iPhone');
  await expect(phoneTile(page, 'My iPhone')).toBeVisible();
  await phone(rig, 'Infinix');
  await request(page, 'Infinix').click();
  await expect(phoneTile(page, 'Infinix')).toBeVisible();
  await expect(tiles(page)).toHaveCount(3);
  await playing(page);
});
