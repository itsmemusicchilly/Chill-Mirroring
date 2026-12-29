import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { loadSettings, saveSettings } from '../src/main/settings.ts';
import { loadOrCreateCert } from '../src/main/cert.ts';

// Windows has no such file modes; there the user's own profile folder keeps others out.
const win = process.platform === 'win32';

test('damaged JSON is preserved and defaults are returned with a warning', t => {
  const dir = mkdtempSync(join(tmpdir(), 'chill-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'settings.json'), '{damaged');
  const { settings, warning } = loadSettings(dir);
  assert.ok(warning);
  assert.equal(readFileSync(join(dir, 'settings.broken.json'), 'utf8'), '{damaged');
  assert.equal(settings.layout, 'standard');
  assert.equal(settings.view, 'grid');
  assert.deepEqual(settings.order, []);
  assert.deepEqual(settings.trusted, {});
  assert.match(settings.computerId, /^[0-9a-f-]{36}$/);
});

test('settings round trip in a new folder and invalid fields use defaults', t => {
  const root = mkdtempSync(join(tmpdir(), 'chill-settings-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'new');
  const { settings } = loadSettings(dir);
  settings.computerId = 'saved-computer';
  settings.layout = 'big';
  settings.view = 'windows';
  settings.order = ['phone'];
  saveSettings(dir, settings);
  assert.deepEqual(loadSettings(dir).settings, settings);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({
    computerId: 123, layout: 'invalid', view: [], order: [42], trusted: { bad: null },
  }));
  const repaired = loadSettings(dir).settings;
  assert.equal(repaired.layout, 'standard');
  assert.equal(repaired.view, 'grid');
  assert.deepEqual(repaired.order, []);
  assert.deepEqual(repaired.trusted, {});
  assert.equal(typeof repaired.computerId, 'string');
});

test('autoAccept is off by default, loaded when saved true, and ignored when not a boolean', t => {
  const dir = mkdtempSync(join(tmpdir(), 'chill-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(loadSettings(dir).settings.autoAccept, false);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ autoAccept: true }));
  assert.equal(loadSettings(dir).settings.autoAccept, true);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ autoAccept: 'yes' }));
  assert.equal(loadSettings(dir).settings.autoAccept, false);
});

test('certificate is reusable, RSA 2048, valid for ten years and key is private', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chill-cert-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pair = await loadOrCreateCert(dir);
  assert.deepEqual(await loadOrCreateCert(dir), pair);
  if (!win) assert.equal(statSync(join(dir, 'key.pem')).mode & 0o777, 0o600);
  const cert = new X509Certificate(pair.cert);
  assert.equal(cert.subject, 'CN=Chill Mirroring');
  assert.equal(createPrivateKey(pair.key).asymmetricKeyDetails?.modulusLength, 2048);
  const years = (Date.parse(cert.validTo) - Date.parse(cert.validFrom)) / (365.25 * 86400000);
  assert.ok(Math.abs(years - 10) < 0.01);
});


test('non-object JSON is preserved as damaged settings', t => {
  const dir = mkdtempSync(join(tmpdir(), 'chill-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const raw of ['[]', 'null', '42']) {
    writeFileSync(join(dir, 'settings.json'), raw);
    const { settings, warning } = loadSettings(dir);
    assert.ok(warning, raw);
    assert.equal(readFileSync(join(dir, 'settings.broken.json'), 'utf8'), raw);
    assert.equal(settings.layout, 'standard');
  }
});

test('invalid or mismatched certificate files are regenerated', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chill-cert-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  const original = await loadOrCreateCert(dir);
  const oldKeyInode = statSync(keyPath).ino;
  const oldCertInode = statSync(certPath).ino;
  writeFileSync(certPath, '');
  const repaired = await loadOrCreateCert(dir);
  assert.ok(repaired.cert.length > 0, 'empty cert was reused');
  assert.notEqual(statSync(keyPath).ino, oldKeyInode);
  assert.notEqual(statSync(certPath).ino, oldCertInode);
  assert.ok(new X509Certificate(repaired.cert).checkPrivateKey(createPrivateKey(repaired.key)));
  writeFileSync(keyPath, original.key);
  const matched = await loadOrCreateCert(dir);
  assert.ok(new X509Certificate(matched.cert).checkPrivateKey(createPrivateKey(matched.key)));
  writeFileSync(keyPath, 'invalid key');
  const valid = await loadOrCreateCert(dir);
  assert.ok(new X509Certificate(valid.cert).checkPrivateKey(createPrivateKey(valid.key)));
  if (!win) assert.equal(statSync(keyPath).mode & 0o777, 0o600);
});


test('settings temp file is synced before rename', t => {
  const dir = mkdtempSync(join(tmpdir(), 'chill-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const trace = join(dir, 'trace.json');
  const moduleUrl = new URL('../src/main/settings.ts', import.meta.url).href;
  execFileSync(process.execPath, [
    '--trace-events-enabled', '--trace-event-categories', 'node.fs.sync',
    '--trace-event-file-pattern', trace, '--input-type=module', '-e',
    `import { loadSettings, saveSettings } from ${JSON.stringify(moduleUrl)};
     saveSettings(${JSON.stringify(dir)}, loadSettings(${JSON.stringify(dir)}).settings);`,
  ]);
  const events: { name: string; ph: string }[] = JSON.parse(readFileSync(trace, 'utf8')).traceEvents;
  const syncEnd = events.findIndex(event => event.name === 'fs.sync.fsync' && event.ph === 'E');
  const renameStart = events.findIndex(event => event.name === 'fs.sync.rename' && event.ph === 'B');
  assert.ok(syncEnd >= 0 && renameStart > syncEnd, 'temp file must be synced before rename');
});
