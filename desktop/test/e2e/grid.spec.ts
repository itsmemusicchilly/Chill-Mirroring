import { networkInterfaces } from 'node:os';
import type { FakePhone } from '../fake-phone.ts';
import { accept, add, expect, layout, order, playing, rememberVideos, request, reservePort, sameVideos, test, tile, tiles } from './rig.ts';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

test('an empty grid shows the steps for each kind of phone and this computer\'s address', async ({ rig }) => {
  const page = await rig.launch();
  const empty = page.locator('#empty');
  await expect(empty).toContainText('Android: Install the app from its APK, open it, and pick this computer.');
  const addresses = Object.values(networkInterfaces()).flatMap(entries => entries ?? [])
    .filter(entry => entry.family === 'IPv4' && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address))
    .map(entry => entry.address);
  const text = await empty.innerText();
  expect(addresses.some(address => text.includes(address))).toBe(true);
  await expect(empty).toContainText('iPhone or iPad: Open Control Centre, tap Screen Mirroring, and pick “Chill Mirroring”.');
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
  await sameVideos(page, false);
  await a!.dropNetwork();
  await expect(tile(page, a!)).toContainText('Reconnecting');
  // It must survive most of the grace period, then disappear around ten seconds.
  await page.waitForTimeout(8_000);
  await expect(tile(page, a!)).toHaveClass(/reconnecting/);
  await expect(tile(page, a!)).toHaveCount(0, { timeout: 4_000 });
  await expect(tile(page, b!)).toBeVisible();
});

test('if its port is taken, the window says so', async ({ rig }) => {
  const occupied = await reservePort(rig.port);
  try {
    const page = await rig.launch();
    await expect(page.locator('#problem')).toHaveText(`Port ${rig.port} is already in use. Close the other app using it and restart.`);
    await expect(page.locator('#problem')).toBeVisible();
  } finally {
    await rig.closeApp();
    await occupied.close();
  }
});

test('a request closes Add phone and announces the request before acceptance', async ({ rig }) => {
  const page = await rig.launch();
  await page.getByRole('button', { name: 'Add phone' }).click();
  await expect(page.locator('#add-phone')).toBeVisible();
  const [phone] = await rig.phones(1);
  await expect.soft(page.locator('#requests .request')).toHaveAttribute('role', 'alert');
  await accept(page, phone!);
  await expect(page.locator('#add-phone')).toBeHidden();
});

test('the application menu is removed outside macOS', async ({ rig }) => {
  test.skip(process.platform === 'darwin');
  await rig.launch();
  expect(await rig.app().evaluate(({ Menu }) => Menu.getApplicationMenu() === null)).toBe(true);
});

test('a muted phone returning after its tile expires stays muted', async ({ rig }) => {
  const page = await rig.launch();
  const [phone] = await add(page, rig, 1, true);
  const phoneTile = tile(page, phone!);
  await phoneTile.hover();
  await phoneTile.getByRole('button', { name: `Mute ${phone!.name}` }).click();
  await phone!.dropNetwork();
  await expect(phoneTile).toHaveClass(/reconnecting/);
  await expect(phoneTile).toHaveCount(0, { timeout: 12_000 });
  await phone!.reconnect();
  await expect(phoneTile).toBeVisible();
  await expect(phoneTile.locator('video')).toHaveJSProperty('muted', true);
  await expect(phoneTile.getByRole('button', { name: `Unmute ${phone!.name}` })).toHaveAttribute('aria-pressed', 'true');
});

test('a phone claiming no sound stays muted even when it sends audio', async ({ rig }) => {
  const page = await rig.launch();
  const [silent] = await rig.phones(1, false, ['Silent'], true);
  await accept(page, silent!);
  const [audible] = await add(page, rig, 1, true);
  await playing(page);
  const video = tile(page, silent!).locator('video');
  await expect.poll(() => video.evaluate(element =>
    ((element as HTMLVideoElement).srcObject as MediaStream).getAudioTracks().length)).toBe(1);
  await expect(video).toHaveJSProperty('muted', true);
  await expect(tile(page, silent!).getByRole('button', { name: 'No sound from Silent' })).toBeDisabled();
  await expect(tile(page, audible!).locator('video')).toHaveJSProperty('muted', false);
});

test('every top bar button and its words fit at the minimum width', async ({ rig }) => {
  const page = await rig.launch();
  await rig.app().evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(480, 600));
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(480);
  const buttons = page.locator('.topbar button:visible');
  await expect(buttons).toHaveCount(4);
  for (const button of await buttons.all()) {
    expect(await button.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight &&
        element.scrollHeight <= element.clientHeight;
    })).toBe(true);
  }
});

test('a phone name containing HTML is displayed literally', async ({ rig }) => {
  const page = await rig.launch();
  const title = await page.title();
  const name = `<img src=x onerror="document.title='broken'">`;
  const [phone] = await rig.phones(1, false, [name]);
  await expect(page.locator('#requests .request .text')).toHaveText(`${name} wants to share its screen`);
  await accept(page, phone!);
  await expect(tile(page, phone!).locator('.name')).toHaveText(name);
  expect(await page.title()).toBe(title);
});

test('the app contacts nothing on the internet', async ({ rig }) => {
  const contacted: string[] = [];
  const proxy = createServer((request, response) => { contacted.push(request.url ?? ''); response.writeHead(502).end(); });
  proxy.on('connect', (request, socket) => { contacted.push(request.url ?? ''); socket.destroy(); });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  try {
    const page = await rig.launch(undefined, [`--proxy-server=127.0.0.1:${(proxy.address() as AddressInfo).port}`]);
    await page.waitForTimeout(4000);
    expect(contacted).toEqual([]);
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
});

test('a Wi-Fi hiccup leaves no lasting delay', async ({ rig }) => {
  const page = await rig.launch();
  const [phone] = await add(page, rig, 1);
  await playing(page);
  await phone!.hiccup(1000);
  await page.waitForTimeout(1500);
  // How long each picture waits in the app between arriving and being shown.
  const waits = await page.evaluate(() => new Promise<number[]>(resolve => {
    const video = document.querySelector<HTMLVideoElement>('#grid video')!, waits: number[] = [];
    const next = (now: number, { receiveTime }: VideoFrameCallbackMetadata) => {
      if (waits.push(now - receiveTime!) === 30) resolve(waits);
      else video.requestVideoFrameCallback(next);
    };
    video.requestVideoFrameCallback(next);
  }));
  expect(waits.sort((a, b) => a - b)[15]).toBeLessThan(80);
});
