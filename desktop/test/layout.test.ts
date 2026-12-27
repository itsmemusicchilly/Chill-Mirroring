import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutRows } from '../src/shared/layout.ts';

test('standard layout distributes phones across rows', () => {
  const standard = { 1: [1], 2: [2], 3: [2, 1], 4: [2, 2], 5: [3, 2], 6: [3, 3], 7: [3, 3, 1], 8: [3, 3, 2], 9: [3, 3, 3], 10: [4, 4, 2] };
  for (const [n, rows] of Object.entries(standard)) {
    assert.deepEqual(layoutRows('standard', +n), { big: false, rows });
  }
});

test('side layout puts all phones in one row', () => {
  assert.deepEqual(layoutRows('side', 5), { big: false, rows: [5] });
});

test('big layout reserves one phone and groups the others beside it', () => {
  assert.deepEqual(layoutRows('big', 1), { big: true, rows: [] });
  assert.deepEqual(layoutRows('big', 4), { big: true, rows: [1, 1, 1] });
  assert.deepEqual(layoutRows('big', 6), { big: true, rows: [2, 2, 1] });
  assert.deepEqual(layoutRows('big', 10), { big: true, rows: [2, 2, 2, 2, 1] });
});

test('empty layouts contain no rows or big phone', () => {
  for (const name of ['standard', 'side', 'big'] as const) {
    assert.deepEqual(layoutRows(name, 0), { big: false, rows: [] });
  }
});
