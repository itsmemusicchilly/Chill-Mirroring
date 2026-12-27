import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PORT, MAX_MESSAGE_BYTES, parsePhoneMessage } from '../src/shared/protocol.ts';

const hello = {
  type: 'hello', v: 1, deviceId: '550e8400-e29b-41d4-a716-446655440000',
  name: 'Phone', audio: false,
};

test('protocol uses the specified port and message size', () => {
  assert.equal(PORT, 47100);
  assert.equal(MAX_MESSAGE_BYTES, 65536);
});

test('parses hello with and without a pairing token', () => {
  assert.deepEqual(parsePhoneMessage(JSON.stringify(hello)), hello);
  const paired = { ...hello, audio: true, token: 'saved-token' };
  assert.deepEqual(parsePhoneMessage(JSON.stringify(paired)), paired);
});

test('rejects invalid JSON, non-message values and unknown types', () => {
  for (const raw of ['{', 'null', '[]', '42', '{"type":"unknown"}']) {
    assert.equal(parsePhoneMessage(raw), null);
  }
});

test('rejects invalid hello fields', () => {
  for (const fields of [
    { v: 2 }, { deviceId: 'not-a-uuid' }, { name: '   ' },
    { name: '\u0000\u007f' }, { audio: 'true' }, { token: 123 },
  ]) {
    assert.equal(parsePhoneMessage(JSON.stringify({ ...hello, ...fields })), null);
  }
});

test('trims names, removes controls and limits them to 64 characters', () => {
  const name = '  A\u0000\u007f\u0085B' + 'x'.repeat(70) + '  ';
  assert.deepEqual(parsePhoneMessage(JSON.stringify({ ...hello, name })), {
    ...hello, name: 'AB' + 'x'.repeat(62),
  });
});

test('parses offer, ICE with nullable fields, and stop', () => {
  for (const message of [
    { type: 'offer', sdp: 'v=0\r\n' },
    { type: 'ice', candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 },
    { type: 'ice', candidate: '', sdpMid: null, sdpMLineIndex: null },
    { type: 'stop' },
  ]) {
    assert.deepEqual(parsePhoneMessage(JSON.stringify(message)), message);
  }
});

test('rejects invalid offer and ICE field types', () => {
  for (const message of [
    { type: 'offer' }, { type: 'offer', sdp: 123 },
    { type: 'ice', candidate: 1, sdpMid: null, sdpMLineIndex: null },
    { type: 'ice', candidate: 'candidate:1', sdpMid: 0, sdpMLineIndex: null },
    { type: 'ice', candidate: 'candidate:1', sdpMid: null, sdpMLineIndex: -1 },
    { type: 'ice', candidate: 'candidate:1', sdpMid: null, sdpMLineIndex: 1.5 },
  ]) {
    assert.equal(parsePhoneMessage(JSON.stringify(message)), null);
  }
});

test('rejects messages above the UTF-8 byte limit', () => {
  const prefix = '{"type":"offer","sdp":"';
  const suffix = '"}';
  const raw = prefix + 'x'.repeat(MAX_MESSAGE_BYTES - prefix.length - suffix.length) + suffix;
  assert.equal(parsePhoneMessage(raw)?.type, 'offer');
  assert.equal(parsePhoneMessage(raw + ' '), null);
  assert.equal(parsePhoneMessage(JSON.stringify({ type: 'offer', sdp: 'é'.repeat(MAX_MESSAGE_BYTES / 2) })), null);
});


test('removes directional formatting characters from phone names', () => {
  const name = 'A\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069B';
  assert.deepEqual(parsePhoneMessage(JSON.stringify({ ...hello, name })), { ...hello, name: 'AB' });
});
