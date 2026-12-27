import type { Chill } from '../preload.ts';
import type { LayoutName } from '../shared/layout.ts';
import { placePhone, swapPhones } from '../shared/order.ts';
import { renderGrid } from './grid.ts';
import { PhoneLink } from './link.ts';
import { popOut } from './popout.ts';
import { PhoneSound } from './sound.ts';

declare global { interface Window { chill: Chill } }

type PageEvent = Parameters<Parameters<Chill['onEvent']>[0]>[0];

type Home = 'grid' | 'window';

type Phone = {
  id: string;
  name: string;
  audio: boolean;
  muted: boolean;
  home: Home;
  link: PhoneLink;
  tile: HTMLElement;
  // Stands in the grid while the tile is in a window.
  slot: HTMLElement;
  video: HTMLVideoElement;
  nameEl: HTMLElement;
  slotName: HTMLElement;
  sound: HTMLButtonElement;
  popOut: HTMLButtonElement;
  disconnect: HTMLButtonElement;
  bringBack: HTMLButtonElement;
  popup?: { close(): void };
  pcm?: PhoneSound;
  dropTimer?: number;
};

const PATH = {
  soundOn: 'M4,9.5H7.5L12,5.5V18.5L7.5,14.5H4Z M15.5,8.8A4.8,4.8,0,0,1,15.5,15.2 M18.2,6.2A8.4,8.4,0,0,1,18.2,17.8',
  muted: 'M4,9.5H7.5L12,5.5V18.5L7.5,14.5H4Z M16,9.5L20.5,14.5 M20.5,9.5L16,14.5',
  noSound: 'M4,9.5H7.5L12,5.5V18.5L7.5,14.5H4Z M16,12H20.5',
  popOut: 'M14,4H20V10 M20,4L12,12 M18,14V19A1,1,0,0,1,17,20H5A1,1,0,0,1,4,19V7A1,1,0,0,1,5,6H10',
  disconnect: 'M6,6L18,18 M18,6L6,18',
  addPhone: 'M13,3H7A2,2,0,0,0,5,5V19A2,2,0,0,0,7,21H15A2,2,0,0,0,17,19V13 M9.5,18H12.5 M18,3.5V8.5 M15.5,6H20.5',
  standard: 'M4.5,4H19.5A1.5,1.5,0,0,1,21,5.5V18.5A1.5,1.5,0,0,1,19.5,20H4.5A1.5,1.5,0,0,1,3,18.5V5.5A1.5,1.5,0,0,1,4.5,4Z M12,4V20 M3,12H21',
  side: 'M4.5,4H19.5A1.5,1.5,0,0,1,21,5.5V18.5A1.5,1.5,0,0,1,19.5,20H4.5A1.5,1.5,0,0,1,3,18.5V5.5A1.5,1.5,0,0,1,4.5,4Z M9,4V20 M15,4V20',
  big: 'M4.5,4H19.5A1.5,1.5,0,0,1,21,5.5V18.5A1.5,1.5,0,0,1,19.5,20H4.5A1.5,1.5,0,0,1,3,18.5V5.5A1.5,1.5,0,0,1,4.5,4Z M12,4V20 M12,12H21',
  chevron: 'M6,9L12,15L18,9',
  check: 'M5,12L10,17L19,7',
};
const LAYOUTS: { name: LayoutName; label: string }[] = [
  { name: 'standard', label: 'Standard' },
  { name: 'side', label: 'Side by side' },
  { name: 'big', label: 'One big' },
];
const RECONNECT_MS = 10_000;
const MAX_REQUESTS_SHOWN = 3;

const chill = window.chill;
const isMac = navigator.userAgent.includes('Macintosh');
const modKey = isMac ? 'Cmd' : 'Ctrl';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const gridEl = $('grid');
const emptyEl = $('empty');
const problemEl = $('problem');
const requestsEl = $('requests');
const moreEl = requestsEl.querySelector<HTMLElement>('.more')!;
const dialog = $<HTMLDialogElement>('add-phone');
const viewButtons = { grid: $('view-grid'), windows: $('view-windows') };
const layoutButton = $('layout-button');
const layoutMenu = $('layout-menu');

let layout: LayoutName = 'standard';
let view: 'grid' | 'windows' = 'grid';
let order: string[] = [];
let dragId: string | null = null;
const phones = new Map<string, Phone>();
const mutedPhones = new Set<string>();
const requests = new Map<string, HTMLElement>();
let autoAccept = false;
const autoAcceptBoxes: HTMLInputElement[] = [];
// One link per AirPlay copy, made when its offer arrives and kept for the phone that takes it.
const slots = new Map<string, PhoneLink>();

function h<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  return el;
}

function icon(d: string, size = 16): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const attrs = {
    viewBox: '0 0 24 24', width: String(size), height: String(size), fill: 'none', stroke: 'currentColor',
    'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  };
  for (const [key, value] of Object.entries(attrs)) svg.setAttribute(key, value);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

function textButton(text: string, className: string, label: string): HTMLButtonElement {
  const button = h('button', `control ${className}`);
  button.type = 'button';
  button.textContent = text;
  button.setAttribute('aria-label', label);
  return button;
}

function save(): void {
  chill.saveState({ layout, view, order });
}

// Where a tile lives: in the main grid, or in a window of its own. Windows view puts every phone
// in a window unless a caller says otherwise; render() then fills the grid.
export function placeTile(id: string, to: Home = view === 'windows' ? 'window' : 'grid'): void {
  const phone = phones.get(id);
  if (!phone || phone.home === to) return;
  if (to === 'window') {
    phone.popup = popOut(phone.tile, `${phone.name} — Chill Mirroring`, () => returnToGrid(id)) ?? undefined;
    if (!phone.popup) return;
  } else {
    phone.popup?.close();
    phone.popup = undefined;
  }
  phone.home = to;
  phone.tile.draggable = to === 'grid';
  refresh(phone);
}

function returnToGrid(id: string): void {
  const phone = phones.get(id);
  if (!phone) return;
  placeTile(id, 'grid');
  render();
  if (document.hasFocus()) phone.tile.focus({ preventScroll: true });
}

function render(): void {
  const focused = document.activeElement;
  const tiles = order.flatMap(id => {
    const phone = phones.get(id);
    return phone ? [phone.home === 'grid' ? phone.tile : phone.slot] : [];
  });
  renderGrid(gridEl, tiles, layout);
  // Some browsers drop focus when an element moves.
  if (focused instanceof HTMLElement && focused !== document.activeElement) focused.focus({ preventScroll: true });
  gridEl.hidden = phones.size === 0;
  emptyEl.hidden = phones.size > 0;
}

function syncToolbar(): void {
  for (const [name, button] of Object.entries(viewButtons)) button.setAttribute('aria-pressed', String(name === view));
  const current = LAYOUTS.find(l => l.name === layout)!;
  $('layout-label').textContent = `Layout: ${current.label}`;
  $('layout-icon').replaceChildren(icon(PATH[layout]));
  for (const item of layoutMenu.children) item.setAttribute('aria-checked', String(item.getAttribute('data-layout') === layout));
}

function swap(a: string, b: string): void {
  if (!phones.has(a) || !phones.has(b)) return;
  order = swapPhones(order, a, b);
  render();
  save();
}

function endDrag(): void {
  dragId = null;
  for (const tile of document.querySelectorAll('.ghost, .dragging, .drop-target')) {
    tile.classList.remove('ghost', 'dragging', 'drop-target');
  }
}

function refresh(p: Phone): void {
  p.tile.setAttribute('aria-label', p.name);
  p.nameEl.textContent = p.name;
  p.nameEl.setAttribute('title', p.name);
  p.video.muted = !p.audio || p.muted;
  p.sound.disabled = !p.audio;
  if (!p.audio) {
    p.sound.setAttribute('aria-label', `No sound from ${p.name}`);
    p.sound.removeAttribute('aria-pressed');
  } else {
    p.sound.setAttribute('aria-label', `${p.muted ? 'Unmute' : 'Mute'} ${p.name}`);
    p.sound.setAttribute('aria-pressed', String(p.muted));
  }
  p.sound.replaceChildren(icon(!p.audio ? PATH.noSound : p.muted ? PATH.muted : PATH.soundOn));
  p.popOut.setAttribute('aria-label', p.home === 'window' ? `Return ${p.name} to grid` : `Pop out ${p.name}`);
  p.slotName.textContent = p.name;
  p.bringBack.setAttribute('aria-label', `Bring ${p.name} back to grid`);
  p.disconnect.setAttribute('aria-label', `Disconnect ${p.name}`);
}

function setReconnecting(p: Phone, on: boolean): void {
  p.tile.classList.toggle('reconnecting', on);
  p.tile.querySelector('.status')?.remove();
  if (!on) return;
  const status = h('div', 'status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-label', `Reconnecting to ${p.name}`);
  const spinner = h('span', 'spinner');
  spinner.setAttribute('aria-hidden', 'true');
  status.append(spinner, 'Reconnecting');
  p.video.parentElement?.append(status);
}

function showVideo(p: Phone): void {
  if (p.video.srcObject !== p.link.stream) p.video.srcObject = p.link.stream;
  if (p.video.paused) void p.video.play().catch(() => {});
}

function slotLink(slotId: string): PhoneLink {
  const found = slots.get(slotId);
  if (found) return found;
  const link = new PhoneLink(slotId, m => chill.send(slotId, m), () => {
    for (const p of phones.values()) if (p.link === link) showVideo(p);
  });
  slots.set(slotId, link);
  return link;
}

function createPhone(id: string, name: string, audio: boolean, slotId?: string): Phone {
  const tile = h('section', 'tile');
  tile.tabIndex = 0;
  tile.draggable = true;
  tile.dataset.deviceId = id;
  tile.dataset.hint = `${modKey}+Left or ${modKey}+Right to move`;

  const head = h('header', 'tile-head');
  const nameEl = h('span', 'name');
  const iconButton = (kind: string) => {
    const button = h('button', `icon-button ${kind}`);
    button.type = 'button';
    return button;
  };
  const sound = iconButton('sound');
  const popOut = iconButton('popout');
  const disconnect = iconButton('disconnect');
  popOut.replaceChildren(icon(PATH.popOut));
  disconnect.replaceChildren(icon(PATH.disconnect));
  head.append(nameEl, sound, popOut, disconnect);

  // The video gets its stream when the first track arrives, never before.
  const video = document.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  const stage = h('div', 'stage');
  stage.append(video);
  tile.append(head, stage);

  const slot = h('section', 'slot');
  slot.dataset.deviceId = id;
  const slotName = h('span', 'slot-name');
  const slotNote = h('span', 'slot-note');
  slotNote.textContent = 'Showing in its own window';
  const bringBack = textButton('Bring back', '', '');
  slot.append(slotName, slotNote, bringBack);

  const p: Phone = {
    id, name, audio, muted: mutedPhones.has(id), home: 'grid', tile, slot, video, nameEl, slotName, sound, popOut, disconnect, bringBack,
    link: slotId ? slotLink(slotId) : new PhoneLink(id, m => chill.send(id, m), () => showVideo(p)),
  };
  refresh(p);

  sound.addEventListener('click', () => {
    p.muted = !p.muted;
    if (p.muted) mutedPhones.add(id);
    else mutedPhones.delete(id);
    refresh(p);
    // What is already scheduled would play on for a moment.
    if (p.muted) { p.pcm?.close(); p.pcm = undefined; }
  });
  popOut.addEventListener('click', () => {
    if (p.home === 'window') return returnToGrid(id);
    placeTile(id, 'window');
    render();
    // The tile left with the focus; a keyboard user lands on the way back.
    if (p.popup && document.hasFocus()) bringBack.focus();
  });
  bringBack.addEventListener('click', () => returnToGrid(id));
  disconnect.addEventListener('click', () => { chill.disconnect(id); removePhone(id); });

  tile.addEventListener('dragstart', e => {
    dragId = id;
    e.dataTransfer?.setData('text/plain', id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    // The drag image is taken after this handler returns, so dim the tile one tick later.
    tile.classList.add('ghost');
    setTimeout(() => { if (dragId === id) tile.classList.replace('ghost', 'dragging'); }, 0);
  });
  tile.addEventListener('dragover', e => {
    if (dragId === null || dragId === id) return;
    e.preventDefault();
    tile.classList.add('drop-target');
  });
  tile.addEventListener('dragleave', e => {
    if (!tile.contains(e.relatedTarget as Node | null)) tile.classList.remove('drop-target');
  });
  tile.addEventListener('drop', e => {
    e.preventDefault();
    const from = dragId;
    endDrag();
    if (from && from !== id) swap(from, id);
  });
  tile.addEventListener('dragend', endDrag);
  return p;
}

function removePhone(id: string): void {
  const p = phones.get(id);
  if (!p) return;
  clearTimeout(p.dropTimer);
  // Closing the window here never reaches returnToGrid: the phone is gone.
  p.popup?.close();
  p.link.close();
  p.pcm?.close();
  p.video.srcObject = null;
  // A removed tile never gets its dragend, so end the drag here.
  if (dragId === id) endDrag();
  phones.delete(id);
  render();
}

function syncRequests(): void {
  [...requests.values()].forEach((row, i) => { row.hidden = i >= MAX_REQUESTS_SHOWN; });
  const extra = Math.max(0, requests.size - MAX_REQUESTS_SHOWN);
  moreEl.hidden = extra === 0;
  moreEl.textContent = `+ ${extra} more waiting`;
  requestsEl.hidden = requests.size === 0;
}

function dropRequest(connId: string): void {
  requests.get(connId)?.remove();
  requests.delete(connId);
  syncRequests();
}

function addRequest(connId: string, name: string): void {
  if (dialog.open) dialog.close();
  const row = h('div', 'request');
  row.setAttribute('role', 'alert');
  const text = h('span', 'text');
  text.textContent = `${name} wants to share its screen`;
  const accept = textButton('Accept', 'primary', `Accept ${name}`);
  const decline = textButton('Decline', '', `Decline ${name}`);
  accept.addEventListener('click', () => { chill.accept(connId); dropRequest(connId); });
  decline.addEventListener('click', () => { chill.decline(connId); dropRequest(connId); });
  row.append(text, accept, decline);
  moreEl.before(row);
  requests.set(connId, row);
  syncRequests();
}

// A code row counts towards the three shown, like a request; a new code for the slot replaces the old one.
function showCode(slot: string, code: string): void {
  if (dialog.open) dialog.close();
  const key = `code:${slot}`;
  let row = requests.get(key);
  if (!row) {
    row = h('div', 'request');
    row.setAttribute('role', 'alert');
    const cancel = textButton('Cancel', '', '');
    cancel.addEventListener('click', () => { chill.disconnect(slot); dropRequest(key); });
    row.append(h('span', 'text'), cancel);
    moreEl.before(row);
    requests.set(key, row);
  }
  const strong = h('strong', 'code');
  strong.textContent = code;
  row.querySelector('.text')!.replaceChildren('Type ', strong, ' on your iPhone or iPad');
  row.querySelector('button')!.setAttribute('aria-label', `Cancel code ${code}`);
  syncRequests();
}

// The name and the problem are shown in both setup places.
function showAirplay(e: Extract<PageEvent, { kind: 'airplay' }>): void {
  const problem = 'problem' in e;
  for (const el of document.querySelectorAll<HTMLElement>('.iphone')) el.hidden = problem;
  for (const el of document.querySelectorAll<HTMLElement>('.airplay-problem')) {
    el.hidden = !problem;
    if ('problem' in e) el.textContent = `iPhone mirroring couldn't start (${e.problem}). Android phones still work.`;
  }
  if ('name' in e) for (const el of document.querySelectorAll('.airplay-name')) el.textContent = e.name;
}

function handle(e: PageEvent): void {
  switch (e.kind) {
    case 'problem': {
      const line = document.createElement('div');
      line.textContent = e.text;
      problemEl.append(line);
      problemEl.hidden = false;
      break;
    }
    case 'full-screen':
      document.querySelector<HTMLElement>('.topbar')!.hidden = e.on;
      break;
    case 'request':
      addRequest(e.connId, e.name);
      break;
    case 'request-gone':
      dropRequest(e.connId);
      break;
    case 'connected': {
      const known = phones.get(e.deviceId);
      if (known && !e.slot) {
        clearTimeout(known.dropTimer);
        known.name = e.name;
        known.audio = e.audio;
        setReconnecting(known, false);
        refresh(known);
      } else {
        // An iPhone back on another copy replaces its old tile; the order keeps its place.
        if (known) removePhone(e.deviceId);
        const p = createPhone(e.deviceId, e.name, e.audio, e.slot);
        phones.set(e.deviceId, p);
        order = placePhone(order, e.deviceId);
        placeTile(e.deviceId);
        // The offer may have come before the phone did.
        if (p.link.stream.getTracks().length > 0) showVideo(p);
        save();
      }
      render();
      break;
    }
    case 'signal':
      phones.get(e.deviceId)?.link.handle(e.message).catch(err => console.error(err));
      break;
    case 'airplay':
      showAirplay(e);
      break;
    case 'slot-signal':
      slotLink(e.slot).handle(e.message).catch(err => console.error(err));
      break;
    case 'sound': {
      const link = slots.get(e.slot);
      const p = link && [...phones.values()].find(q => q.link === link);
      if (!p || p.video.muted) break;
      p.pcm ??= new PhoneSound();
      p.pcm.play(e.data);
      break;
    }
    case 'slot-gone':
      for (const p of phones.values()) if (p.link === slots.get(e.slot)) { p.pcm?.close(); p.pcm = undefined; }
      slots.get(e.slot)?.close();
      slots.delete(e.slot);
      dropRequest(`code:${e.slot}`);
      break;
    case 'code':
      showCode(e.slot, e.code);
      break;
    case 'code-gone':
      dropRequest(`code:${e.slot}`);
      break;
    case 'dropped': {
      const p = phones.get(e.deviceId);
      if (!p) break;
      setReconnecting(p, true);
      clearTimeout(p.dropTimer);
      p.dropTimer = window.setTimeout(() => removePhone(p.id), RECONNECT_MS);
      break;
    }
    case 'stopped':
      removePhone(e.deviceId);
      break;
  }
}

function fillSetup(into: HTMLElement, addresses: string[]): void {
  into.append(($('setup') as HTMLTemplateElement).content.cloneNode(true));
  const list = into.querySelector('.addresses')!;
  addresses.forEach((address, i) => {
    const code = h('code', 'address');
    code.textContent = address;
    list.append(i === 0 ? '' : ', ', code);
  });
  into.querySelector<HTMLElement>('.type-address')!.hidden = addresses.length === 0;
  const box = into.querySelector<HTMLInputElement>('.auto-accept input')!;
  const note = into.querySelector('.auto-accept .note')!;
  // The template is filled in twice on one page.
  note.id = `auto-accept-note-${autoAcceptBoxes.length}`;
  box.setAttribute('aria-describedby', note.id);
  box.checked = autoAccept;
  autoAcceptBoxes.push(box);
  box.addEventListener('change', () => {
    autoAccept = box.checked;
    for (const other of autoAcceptBoxes) other.checked = autoAccept;
    chill.setAutoAccept(autoAccept);
  });
  into.querySelector('.forget')!.addEventListener('click', () => {
    chill.forgetAll();
    order = order.filter(id => phones.has(id));
    save();
  });
}

function setMenu(open: boolean): void {
  layoutMenu.hidden = !open;
  layoutButton.setAttribute('aria-expanded', String(open));
  if (open) (layoutMenu.querySelector<HTMLElement>('[aria-checked="true"]') ?? layoutMenu.firstElementChild as HTMLElement).focus();
}

function buildToolbar(): void {
  $('layout-chevron').replaceChildren(icon(PATH.chevron, 12));
  $('add-icon').replaceChildren(icon(PATH.addPhone));
  dialog.querySelector('.close')!.replaceChildren(icon(PATH.disconnect));

  for (const { name, label } of LAYOUTS) {
    const item = h('button', '');
    item.type = 'button';
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('data-layout', name);
    item.tabIndex = -1;
    const text = h('span', 'label');
    text.textContent = label;
    const check = h('span', 'check');
    check.append(icon(PATH.check));
    item.append(icon(PATH[name]), text, check);
    item.addEventListener('click', () => {
      layout = name;
      syncToolbar();
      render();
      save();
      setMenu(false);
      layoutButton.focus();
    });
    layoutMenu.append(item);
  }

  layoutButton.addEventListener('click', () => setMenu(Boolean(layoutMenu.hidden)));
  layoutMenu.addEventListener('keydown', e => {
    const items = [...layoutMenu.children] as HTMLElement[];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape' || e.key === 'Tab') {
      setMenu(false);
      if (e.key === 'Escape') layoutButton.focus();
      return;
    }
    const target = e.key === 'ArrowDown' ? items[(at + 1) % items.length]
      : e.key === 'ArrowUp' ? items[(at - 1 + items.length) % items.length]
      : e.key === 'Home' ? items[0]
      : e.key === 'End' ? items.at(-1)
      : undefined;
    if (!target) return;
    e.preventDefault();
    target.focus();
  });
  document.addEventListener('click', e => {
    if (!layoutMenu.hidden && !layoutMenu.contains(e.target as Node) && !layoutButton.contains(e.target as Node)) setMenu(false);
  });

  for (const [name, button] of Object.entries(viewButtons)) {
    button.addEventListener('click', () => {
      view = name as typeof view;
      for (const id of phones.keys()) placeTile(id);
      syncToolbar();
      render();
      save();
    });
  }

  $('add-button').addEventListener('click', () => dialog.showModal());
  dialog.querySelector('.close')!.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });

  gridEl.addEventListener('keydown', e => {
    if ((isMac ? !e.metaKey : !e.ctrlKey) || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    const id = (e.target as Element).closest<HTMLElement>('.tile')?.dataset.deviceId;
    if (!id) return;
    const shown = order.filter(other => phones.get(other)?.home === 'grid');
    const neighbour = shown[shown.indexOf(id) + (e.key === 'ArrowLeft' ? -1 : 1)];
    if (!neighbour) return;
    e.preventDefault();
    swap(id, neighbour);
  });
}

buildToolbar();
const ready = chill.getState().then(state => {
  layout = state.layout;
  view = state.view;
  order = state.order;
  autoAccept = state.autoAccept;
  fillSetup(emptyEl, state.addresses);
  fillSetup(dialog.querySelector<HTMLElement>('.setup')!, state.addresses);
  syncToolbar();
  render();
});
// Events can arrive before the saved state is loaded; they wait so the saved order applies.
chill.onEvent(e => { void ready.then(() => handle(e)); });
