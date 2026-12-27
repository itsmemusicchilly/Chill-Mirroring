import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { LayoutName } from '../shared/layout.ts';

export type Settings = {
  computerId: string;
  layout: LayoutName;
  view: 'grid' | 'windows';
  order: string[];
  autoAccept: boolean;
  trusted: Record<string, { name: string; tokenHash: string }>;
};

function defaults(): Settings {
  return { computerId: randomUUID(), layout: 'standard', view: 'grid', order: [], autoAccept: false, trusted: {} };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function loadSettings(dir: string): { settings: Settings; warning?: string } {
  const settings = defaults();
  const path = join(dir, 'settings.json');
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { settings };
    return { settings, warning: String(error) };
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
    if (!record(data)) throw new Error('Settings must be an object');
  } catch {
    try {
      renameSync(path, join(dir, 'settings.broken.json'));
    } catch (error) {
      return { settings, warning: `Damaged settings could not be moved: ${error}` };
    }
    return { settings, warning: 'Damaged settings moved to settings.broken.json' };
  }
  if (typeof data.computerId === 'string' && data.computerId.trim().length > 0) {
    settings.computerId = data.computerId;
  }
  if (data.layout === 'standard' || data.layout === 'side' || data.layout === 'big') settings.layout = data.layout;
  if (data.view === 'grid' || data.view === 'windows') settings.view = data.view;
  if (Array.isArray(data.order) && data.order.every(id => typeof id === 'string' && id.length > 0)) {
    settings.order = [...new Set(data.order)];
  }
  if (typeof data.autoAccept === 'boolean') settings.autoAccept = data.autoAccept;
  if (record(data.trusted)) {
    settings.trusted = Object.fromEntries(Object.entries(data.trusted).filter(
      (entry): entry is [string, Settings['trusted'][string]] => {
        const value = entry[1];
        return record(value) && typeof value.name === 'string' && value.name.trim().length > 0
          && typeof value.tokenHash === 'string' && /^[0-9a-f]{64}$/i.test(value.tokenHash);
      },
    ));
  }
  return { settings };
}

export function saveSettings(dir: string, s: Settings): void {
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `settings.${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, JSON.stringify(s, null, 2), { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temp, join(dir, 'settings.json'));
  } finally {
    rmSync(temp, { force: true });
  }
}
