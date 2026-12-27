import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { loadSettings, saveSettings } from '../src/main/settings.ts';
import { loadOrCreateCert } from '../src/main/cert.ts';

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

test('certificate is reusable, RSA 2048, valid for ten years and key is private', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chill-cert-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pair = await loadOrCreateCert(dir);
  assert.deepEqual(await loadOrCreateCert(dir), pair);
  assert.equal(statSync(join(dir, 'key.pem')).mode & 0o777, 0o600);
  const cert = new X509Certificate(pair.cert);
  assert.equal(cert.subject, 'CN=Chill Mirroring');
  assert.equal(createPrivateKey(pair.key).asymmetricKeyDetails?.modulusLength, 2048);
  const years = (Date.parse(cert.validTo) - Date.parse(cert.validFrom)) / (365.25 * 86400000);
  assert.ok(Math.abs(years - 10) < 0.01);
});
