import { app, BrowserWindow, ipcMain, Menu, session } from 'electron';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MAX_MESSAGE_BYTES, PORT } from '../shared/protocol.ts';
import type { ComputerMessage } from '../shared/protocol.ts';
import { loadOrCreateCert } from './cert.ts';
import { advertise, lanAddresses } from './discovery.ts';
import { startServer } from './server.ts';
import type { PhoneServer, ServerEvent } from './server.ts';
import { loadSettings, saveSettings } from './settings.ts';
import type { Settings } from './settings.ts';
import { isTrusted, issueToken } from './trust.ts';
import { startAirplay } from './airplay.ts';
import type { Airplay, AirplayEvent } from './airplay.ts';
import { startMirroring360 } from './mirroring360.ts';
import type { Mirroring360, SoundEvent } from './mirroring360.ts';

type Event = ServerEvent | AirplayEvent | SoundEvent | { kind: 'problem'; text: string } | { kind: 'full-screen'; on: boolean };
const pagePath = join(__dirname, 'index.html');
const pageUrl = pathToFileURL(pagePath).href;
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

app.commandLine.appendSwitch('disable-accelerated-video-decode');
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
// Shows each picture as soon as it arrives. Otherwise Chromium waits longer after every Wi-Fi hiccup, over a second on a real phone.
app.commandLine.appendSwitch('force-fieldtrials', 'WebRTC-ForcePlayoutDelay/min_ms:0,max_ms:0/');

const secureWebPreferences = {
  contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false,
  autoplayPolicy: 'no-user-gesture-required',
} satisfies Electron.WebPreferences;

let window: BrowserWindow | undefined;
const popouts = new Set<BrowserWindow>();
let server: PhoneServer | undefined;
let airplay: Airplay | undefined;
let mirroring360: Mirroring360 | undefined;
let closing = false;
let stopAnnouncement: (() => void) | undefined;
let ready = false;
const pending: Event[] = [];

function publish(event: Event) {
  if (ready && window && !window.isDestroyed()) window.webContents.send('chill:event', event);
  else pending.push(event);
}

function problem(text: string) {
  publish({ kind: 'problem', text });
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function id(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
function signal(value: unknown): ComputerMessage | undefined {
  if (!record(value)) return;
  if (value.type === 'answer' && typeof value.sdp === 'string') {
    const message = { type: 'answer' as const, sdp: value.sdp };
    if (Buffer.byteLength(JSON.stringify(message)) <= MAX_MESSAGE_BYTES) return message;
  }
  if (value.type === 'ice' && typeof value.candidate === 'string' &&
      (value.sdpMid === null || typeof value.sdpMid === 'string') &&
      (value.sdpMLineIndex === null || (typeof value.sdpMLineIndex === 'number' &&
        Number.isSafeInteger(value.sdpMLineIndex) && value.sdpMLineIndex >= 0))) {
    const message = { type: 'ice' as const, candidate: value.candidate, sdpMid: value.sdpMid, sdpMLineIndex: value.sdpMLineIndex };
    if (Buffer.byteLength(JSON.stringify(message)) <= MAX_MESSAGE_BYTES) return message;
  }
}
function fullScreenKey(target: BrowserWindow) {
  target.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.key !== 'F11' || input.isAutoRepeat) return;
    event.preventDefault();
    target.setFullScreen(!target.isFullScreen());
  });
}
function focusWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.focus();
}

async function start() {
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  const dir = app.getPath('userData');
  const { settings, warning } = loadSettings(dir);
  if (warning) problem(warning);
  function persist(next: Settings) {
    try {
      saveSettings(dir, next);
      Object.assign(settings, next);
      return true;
    } catch (error) {
      problem(String(error));
      return false;
    }
  }
  persist(settings);

  // With the switch on, nobody is asked; the page never sees the request.
  function route(event: Event) {
    if (event.kind === 'request' && settings.autoAccept) {
      server?.accept(event.connId);
      mirroring360?.accept(event.connId);
    } else publish(event);
  }

  // Otherwise Electron downloads a dictionary from Google; turning the spell checker off doesn't stop that.
  session.defaultSession.setSpellCheckerLanguages([]);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (details.url === pageUrl) {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } });
    } else callback({});
  });

  window = new BrowserWindow({
    width: 1280, height: 800, minWidth: 480, minHeight: 360,
    webPreferences: { ...secureWebPreferences, preload: join(__dirname, 'preload.cjs') },
  });
  const contents = window.webContents;
  fullScreenKey(window);
  window.on('enter-full-screen', () => publish({ kind: 'full-screen', on: true }));
  window.on('leave-full-screen', () => publish({ kind: 'full-screen', on: false }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-frame-navigate', event => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => url === 'about:blank'
    ? {
      action: 'allow',
      // No preload: a pop-out has no way to talk to the app.
      overrideBrowserWindowOptions: { width: 400, height: 720, minWidth: 240, minHeight: 240, webPreferences: secureWebPreferences },
    }
    : { action: 'deny' });
  contents.on('did-create-window', popout => {
    popout.removeMenu();
    fullScreenKey(popout);
    popout.webContents.on('will-navigate', event => event.preventDefault());
    popout.webContents.on('will-frame-navigate', event => event.preventDefault());
    popout.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    popouts.add(popout);
    popout.once('closed', () => popouts.delete(popout));
  });
  window.once('closed', () => { for (const popout of popouts) popout.destroy(); });
  const validSender = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    event.sender === contents && event.senderFrame === contents.mainFrame && event.senderFrame?.url === pageUrl;
  ipcMain.on('chill:ready', event => {
    if (!validSender(event) || ready) return;
    ready = true;
    for (const item of pending.splice(0)) publish(item);
  });
  ipcMain.on('chill:accept', (event, connId: unknown) => {
    if (!validSender(event) || !id(connId)) return;
    server?.accept(connId);
    mirroring360?.accept(connId);
  });
  ipcMain.on('chill:decline', (event, connId: unknown) => {
    if (!validSender(event) || !id(connId)) return;
    server?.decline(connId);
    mirroring360?.decline(connId);
  });
  ipcMain.on('chill:disconnect', (event, deviceId: unknown) => {
    if (validSender(event) && id(deviceId) && !airplay?.disconnect(deviceId) && !mirroring360?.disconnect(deviceId)) server?.disconnect(deviceId);
  });
  ipcMain.on('chill:send', (event, deviceId: unknown, value: unknown) => {
    if (!validSender(event) || !id(deviceId)) return;
    const message = signal(value);
    if (message) {
      server?.send(deviceId, message);
      airplay?.send(deviceId, message);
      mirroring360?.send(deviceId, message);
    }
  });
  ipcMain.handle('chill:getState', event => {
    if (!validSender(event)) throw new Error('Invalid IPC sender');
    return { layout: settings.layout, view: settings.view, order: settings.order, addresses: lanAddresses(), autoAccept: settings.autoAccept };
  });
  ipcMain.on('chill:saveState', (event, value: unknown) => {
    if (!validSender(event) || !record(value)) return;
    const { layout, view, order } = value;
    if ((layout !== 'standard' && layout !== 'side' && layout !== 'big') ||
        (view !== 'grid' && view !== 'windows') || !Array.isArray(order) || !order.every(value => typeof value === 'string' && value.length > 0)) return;
    persist({ ...settings, layout, view, order: [...new Set(order)] });
  });
  ipcMain.on('chill:setAutoAccept', (event, on: unknown) => {
    if (validSender(event) && typeof on === 'boolean' && persist({ ...settings, autoAccept: on })) airplay?.setOpen(on);
  });
  ipcMain.on('chill:forgetAll', event => {
    if (validSender(event)) {
      persist({ ...settings, trusted: {} });
      void airplay?.forget().catch(error => problem(String(error)));
    }
  });

  const port = Number(process.env.CHILL_PORT ?? PORT);
  try {
    const pair = await loadOrCreateCert(dir);
    server = await startServer({
      port, ...pair, onEvent: route,
      isTrusted: (deviceId, token) => isTrusted(settings, deviceId, token),
      issueToken: (deviceId, name) => {
        const next = { ...settings, trusted: { ...settings.trusted } };
        const token = issueToken(next, deviceId, name);
        // A phone let in without asking must ask again next time.
        if (!settings.autoAccept && !persist(next)) throw new Error('Could not remember phone');
        return token;
      },
    });
    stopAnnouncement = advertise({ name: hostname(), computerId: settings.computerId, port });
  } catch (error) {
    problem((error as NodeJS.ErrnoException).code === 'EADDRINUSE'
      ? `Port ${port} is already in use. Close the other app using it and restart.`
      : String(error));
  }
  const mirroringPort = Number(process.env.CHILL_MIRRORING360_PORT ?? 7100);
  const airplayPort = Number(process.env.CHILL_AIRPLAY_PORT ?? 47110);
  try {
    // Copy n of AirPlay uses airplayPort + 10n to +2, so +3 is free.
    mirroring360 = await startMirroring360({ port: mirroringPort, soundPort: airplayPort + 3, onEvent: route, onPicture: address => airplay?.sound(address) });
  } catch (error) {
    problem((error as NodeJS.ErrnoException).code === 'EADDRINUSE'
      ? `Mirroring360 can't connect: port ${mirroringPort} is already in use.`
      : String(error));
  }
  airplay = startAirplay({
    program: process.env.CHILL_UXPLAY ?? (app.isPackaged
      ? join(process.resourcesPath, 'uxplay', process.platform === 'win32' ? 'uxplay.exe' : 'uxplay') : join(__dirname, '..', 'uxplay', 'out', process.platform === 'win32' ? 'uxplay.exe' : 'uxplay')),
    dir, computerId: settings.computerId, port: airplayPort, onEvent: publish, open: settings.autoAccept,
    soundPort: mirroring360?.soundPort, onSound: (address, timingPort) => mirroring360?.sound(address, timingPort),
    onSoundWait: address => mirroring360?.soundWait(address),
  });
  if (!window.isDestroyed()) await window.loadFile(pagePath);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', focusWindow);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    stopAnnouncement?.();
    stopAnnouncement = undefined;
    if (closing) { event.preventDefault(); return; }
    if (!server && !airplay && !mirroring360) return;
    event.preventDefault();
    closing = true;
    void Promise.allSettled([server?.close(), airplay?.close(), mirroring360?.close()]).then(results => {
      for (const result of results) if (result.status === 'rejected') console.error(result.reason);
      server = undefined;
      airplay = undefined;
      mirroring360 = undefined;
      closing = false;
      app.quit();
    });
  });
  void app.whenReady().then(start).catch(error => { console.error(error); app.quit(); });
}
