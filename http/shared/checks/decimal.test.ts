import { expect, it } from 'vitest';
import { compareDecimals, isDecimal } from './decimal';

it.each([
  ['1', '1.0', 0],
  ['1e3', '1000', 0],
  ['-0', '0', 0],
  ['0.1', '0.10000000000000000001', -1],
  ['9007199254740993', '9007199254740992', 1],
  ['-2', '1', -1],
  ['1e999999', '1', 1],
  ['-1e999999', '-1', -1],
  ['0e5000', '0', 0],
  ['1e-999999', '0', 1],
  ['0.09', '0.1', -1],
  [`1${'0'.repeat(2001)}`, '1', undefined],
  ['1', 'x', undefined],
  ['', '1', undefined]
])('compares %s with %s', (a, b, order) => {
  expect(compareDecimals(a, b)).toBe(order);
});

it('knows a number', () => {
  expect(['5', ' -1.5e-3 ', '٣', '0x10', '1,5'].map(isDecimal)).toEqual([
    true,
    true,
    false,
    false,
    false
  ]);
});
