import { app, BrowserWindow, ipcMain, session } from 'electron';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MAX_MESSAGE_BYTES, PORT } from '../shared/protocol.ts';
import type { ComputerMessage } from '../shared/protocol.ts';
import { loadOrCreateCert } from './cert.ts';
import { advertise } from './discovery.ts';
import { startServer } from './server.ts';
import type { PhoneServer, ServerEvent } from './server.ts';
import { loadSettings, saveSettings } from './settings.ts';
import type { Settings } from './settings.ts';
import { isTrusted, issueToken } from './trust.ts';

type Event = ServerEvent | { kind: 'problem'; text: string };
const pagePath = join(__dirname, 'index.html');
const pageUrl = pathToFileURL(pagePath).href;
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

app.commandLine.appendSwitch('disable-accelerated-video-decode');
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

const secureWebPreferences = {
  contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false,
  autoplayPolicy: 'no-user-gesture-required',
} satisfies Electron.WebPreferences;

let window: BrowserWindow | undefined;
const popouts = new Set<BrowserWindow>();
let server: PhoneServer | undefined;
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

function addresses(): string[] {
  const cards = Object.entries(networkInterfaces())
    .filter(([name]) => !/docker|bridge|veth|virbr|tailscale|wireguard|^(?:br[-\d]|wg(?:\d|[-_])|tun|tap)/i.test(name))
    .sort(([a], [b]) => Number(!/^(en|eth|wl|wlan|wi)/i.test(a)) - Number(!/^(en|eth|wl|wlan|wi)/i.test(b)));
  return [...new Set(cards.flatMap(([, entries]) => (entries ?? [])
    .filter(entry => entry.family === 'IPv4' && !entry.internal &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address))
    .map(entry => entry.address)))];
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
function focusWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.focus();
}

async function start() {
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
    if (validSender(event) && id(connId)) server?.accept(connId);
  });
  ipcMain.on('chill:decline', (event, connId: unknown) => {
    if (validSender(event) && id(connId)) server?.decline(connId);
  });
  ipcMain.on('chill:disconnect', (event, deviceId: unknown) => {
    if (validSender(event) && id(deviceId)) server?.disconnect(deviceId);
  });
  ipcMain.on('chill:send', (event, deviceId: unknown, value: unknown) => {
    if (!validSender(event) || !id(deviceId)) return;
    const message = signal(value);
    if (message) server?.send(deviceId, message);
  });
  ipcMain.handle('chill:getState', event => {
    if (!validSender(event)) throw new Error('Invalid IPC sender');
    return { layout: settings.layout, view: settings.view, order: settings.order, addresses: addresses() };
  });
  ipcMain.on('chill:saveState', (event, value: unknown) => {
    if (!validSender(event) || !record(value)) return;
    const { layout, view, order } = value;
    if ((layout !== 'standard' && layout !== 'side' && layout !== 'big') ||
        (view !== 'grid' && view !== 'windows') || !Array.isArray(order) || !order.every(value => typeof value === 'string' && value.length > 0)) return;
    persist({ ...settings, layout, view, order: [...new Set(order)] });
  });
  ipcMain.on('chill:forgetAll', event => {
    if (validSender(event)) persist({ ...settings, trusted: {} });
  });

  const port = Number(process.env.CHILL_PORT ?? PORT);
  try {
    const pair = await loadOrCreateCert(dir);
    server = await startServer({
      port, ...pair, onEvent: publish,
      isTrusted: (deviceId, token) => isTrusted(settings, deviceId, token),
      issueToken: (deviceId, name) => {
        const next = { ...settings, trusted: { ...settings.trusted } };
        const token = issueToken(next, deviceId, name);
        if (!persist(next)) throw new Error('Could not remember phone');
        return token;
      },
    });
    stopAnnouncement = advertise({ name: hostname(), computerId: settings.computerId, port });
  } catch (error) {
    problem((error as NodeJS.ErrnoException).code === 'EADDRINUSE'
      ? `Port ${port} is already in use. Close the other app using it and restart.`
      : String(error));
  }
  if (!window.isDestroyed()) await window.loadFile(pagePath);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', focusWindow);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    stopAnnouncement?.();
    stopAnnouncement = undefined;
    if (!server) return;
    event.preventDefault();
    const closing = server;
    server = undefined;
    void closing.close().catch(console.error).finally(() => app.quit());
  });
  void app.whenReady().then(start).catch(error => { console.error(error); app.quit(); });
}
