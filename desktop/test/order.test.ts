import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placePhone, swapPhones } from '../src/shared/order.ts';

test('placePhone keeps known phones in their saved positions', () => {
  assert.deepEqual(placePhone(['a', 'b'], 'a'), ['a', 'b']);
});

test('placePhone appends a new phone without mutating the saved order', () => {
  const order = ['a'];
  assert.deepEqual(placePhone(order, 'b'), ['a', 'b']);
  assert.deepEqual(order, ['a']);
});

test('swapPhones preserves the positions of disconnected phones', () => {
  const order = ['a', 'gone', 'b'];
  assert.deepEqual(swapPhones(order, 'a', 'b'), ['b', 'gone', 'a']);
  assert.deepEqual(order, ['a', 'gone', 'b']);
});

test('swapPhones leaves the order unchanged if a phone is missing or both are the same', () => {
  assert.deepEqual(swapPhones(['a', 'b'], 'a', 'missing'), ['a', 'b']);
  assert.deepEqual(swapPhones(['a', 'b'], 'a', 'a'), ['a', 'b']);
});
