import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { issueToken, isTrusted } from '../src/main/trust.ts';
import type { Settings } from '../src/main/settings.ts';

test('tokens are random, hashed, device-specific and replaced when reissued', () => {
  const s: Settings = { computerId: 'computer', layout: 'standard', view: 'grid', order: [], autoAccept: false, trusted: {} };
  const token = issueToken(s, 'phone', 'Phone');
  assert.equal(Buffer.from(token, 'hex').length, 32);
  assert.deepEqual(s.trusted.phone, { name: 'Phone', tokenHash: createHash('sha256').update(token).digest('hex') });
  assert.ok(isTrusted(s, 'phone', token));
  assert.equal(isTrusted(s, 'phone'), false);
  assert.equal(isTrusted(s, 'phone', 'wrong'), false);
  assert.equal(isTrusted(s, 'other', token), false);
  const next = issueToken(s, 'phone', 'Renamed');
  assert.notEqual(next, token);
  assert.equal(isTrusted(s, 'phone', token), false);
  assert.ok(isTrusted(s, 'phone', next));
  assert.equal(isTrusted(s, 'toString', token), false);
});
