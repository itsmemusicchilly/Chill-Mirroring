import { contextBridge, ipcRenderer } from 'electron';
import type { AirplayEvent } from './main/airplay.ts';
import type { SoundEvent } from './main/mirroring360.ts';
import type { ServerEvent } from './main/server.ts';
import type { ComputerMessage } from './shared/protocol.ts';
import type { LayoutName } from './shared/layout.ts';

type State = { layout: LayoutName; view: 'grid' | 'windows'; order: string[] };
export type Chill = {
  onEvent(cb: (e: ServerEvent | AirplayEvent | SoundEvent | { kind: 'problem'; text: string } | { kind: 'full-screen'; on: boolean }) => void): void;
  accept(connId: string): void;
  decline(connId: string): void;
  send(deviceId: string, m: ComputerMessage): void;
  disconnect(deviceId: string): void;
  getState(): Promise<State & { addresses: string[]; autoAccept: boolean }>;
  saveState(s: State): void;
  forgetAll(): void;
  setAutoAccept(on: boolean): void;
};

const chill: Chill = {
  onEvent(cb) {
    ipcRenderer.on('chill:event', (_event, value) => cb(value));
    ipcRenderer.send('chill:ready');
  },
  accept: connId => ipcRenderer.send('chill:accept', connId),
  decline: connId => ipcRenderer.send('chill:decline', connId),
  send: (deviceId, m) => ipcRenderer.send('chill:send', deviceId, m),
  disconnect: deviceId => ipcRenderer.send('chill:disconnect', deviceId),
  getState: () => ipcRenderer.invoke('chill:getState'),
  saveState: s => ipcRenderer.send('chill:saveState', s),
  forgetAll: () => ipcRenderer.send('chill:forgetAll'),
  setAutoAccept: on => ipcRenderer.send('chill:setAutoAccept', on),
};

contextBridge.exposeInMainWorld('chill', chill);
