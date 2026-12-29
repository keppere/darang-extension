import { describe, expect, it } from 'vitest';
import { asReal, sqliteLiteral } from './sqliteValues';

describe('sqliteLiteral', () => {
  it.each([
    [Infinity, '9e999'],
    [-Infinity, '-9e999'],
    [asReal(5), '5.0'],
    [asReal(0.1), '0.1'],
    [asReal(1e21), '1e+21'],
    [asReal(-Infinity), '-9e999'],
    [9007199254740993n, '9007199254740993'],
    [5, null],
    ['5', null],
    [null, null]
  ])('writes %s as %s', (value, literal) => {
    expect(sqliteLiteral(value)).toBe(literal);
  });
});
