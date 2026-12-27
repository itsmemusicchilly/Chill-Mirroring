import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startFakeMirroring360 } from '../fake-mirroring360.ts';
import type { FakeMirroring360 } from '../fake-mirroring360.ts';
import { add, expect, playing, request, test, tiles } from './rig.ts';
import type { Fixture } from './rig.ts';

// The page names this phone by an ID made inside the app, so its tile is found by name.
const phoneTile = (page: Page, name: string) => page.locator(`#grid .tile[aria-label="${name}"]`);
const started: FakeMirroring360[] = [];
let count = 0;

// Every frame has its length in front, 2 bytes.
const eld = readFileSync(fileURLToPath(new URL('../media/sound.eld', import.meta.url)));
const frames: Buffer[] = [];
for (let at = 0; at < eld.length; at += 2 + frames.at(-1)!.length) frames.push(eld.subarray(at + 2, at + 2 + eld.readUInt16BE(at)));

test.afterEach(() => {
  for (const phone of started.splice(0)) phone.stop();
});

async function phone(rig: Fixture, name: string, sound?: { port: number; frames: Buffer[] }) {
  const fake = await startFakeMirroring360({
    port: rig.mirroring360Port, name, deviceId: `0xBC:ED:D8:40:B2:${(count++ % 256).toString(16).padStart(2, '0').toUpperCase()}`, sound,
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

test('a phone with sound plays it, can be muted, and plays on in its own window', async ({ rig }) => {
  const page = await rig.launch();
  await page.evaluate(() => {
    const seen = window as unknown as { starts: number; peak: number };
    seen.starts = 0;
    seen.peak = 0;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, when?: number) {
      seen.starts++;
      for (let c = 0; this.buffer && c < this.buffer.numberOfChannels; c++) {
        for (const value of this.buffer.getChannelData(c)) seen.peak = Math.max(seen.peak, Math.abs(value));
      }
      start.call(this, when);
    };
  });
  const heard = () => page.evaluate(() => {
    const { starts, peak } = window as unknown as { starts: number; peak: number };
    return { starts, peak };
  });
  await phone(rig, 'Infinix', { port: rig.soundPort, frames });
  await rig.iphone(0, 'line chill sound 127.0.0.1 6001');
  expect((await heard()).starts).toBe(0);
  await request(page, 'Infinix').click();
  const mine = phoneTile(page, 'Infinix');
  await expect(mine).toBeVisible();
  await mine.hover();
  const mute = mine.getByRole('button', { name: 'Mute Infinix' });
  await expect(mute).toBeEnabled();
  await expect.poll(async () => (await heard()).starts).toBeGreaterThan(5);
  expect((await heard()).peak).toBeGreaterThan(0.05);

  await mute.click();
  await page.waitForTimeout(500);
  const muted = (await heard()).starts;
  await page.waitForTimeout(500);
  expect((await heard()).starts).toBe(muted);
  await mine.getByRole('button', { name: 'Unmute Infinix' }).click();
  await expect.poll(async () => (await heard()).starts).toBeGreaterThan(muted + 5);

  await mine.hover();
  await mine.getByRole('button', { name: 'Pop out Infinix' }).click();
  await expect(mine).toHaveCount(0);
  const popped = (await heard()).starts;
  await expect.poll(async () => (await heard()).starts).toBeGreaterThan(popped + 5);
});
