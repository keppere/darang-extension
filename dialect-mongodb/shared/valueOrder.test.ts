import { describe, expect, it } from 'vitest';
import { readValueText } from './mongoFilterText';
import { compareMongoValues } from './valueOrder';

const value = (text: string) => {
  const read = readValueText(text);
  if (!read.ok) throw new Error(read.error.message);
  return read.value;
};
const sorted = (...texts: string[]) =>
  [...texts].sort((a, b) => compareMongoValues(value(a), value(b)));

describe('compareMongoValues', () => {
  it('orders the types as the server does', () => {
    expect(
      sorted('ISODate("2026-01-01")', 'true', '[1]', '{ a: 1 }', '"a"', '1', 'null', 'MinKey()')
    ).toEqual(['MinKey()', 'null', '1', '"a"', '{ a: 1 }', '[1]', 'true', 'ISODate("2026-01-01")']);
  });

  it('compares numbers by value, whatever their type, and long ones exactly', () => {
    expect(sorted('10', 'NumberDecimal("2.5")', 'NumberLong("9")', 'NaN')).toEqual([
      'NaN',
      'NumberDecimal("2.5")',
      'NumberLong("9")',
      '10'
    ]);
    expect(sorted('NumberLong("9007199254740993")', 'NumberLong("9007199254740992")')).toEqual([
      'NumberLong("9007199254740992")',
      'NumberLong("9007199254740993")'
    ]);
  });

  it('compares dates, objects and arrays from the front', () => {
    expect(sorted('ISODate("2026-02-01")', 'ISODate("1960-02-01")')[0]).toContain('1960');
    expect(sorted('{ a: 2 }', '{ a: 1, b: 1 }', '{ a: 1 }')).toEqual([
      '{ a: 1 }',
      '{ a: 1, b: 1 }',
      '{ a: 2 }'
    ]);
    expect(sorted('[2]', '[1, 5]', '[1]')).toEqual(['[1]', '[1, 5]', '[2]']);
  });

  it('takes a missing value for null', () => {
    expect(compareMongoValues(undefined, value('null'))).toBe(0);
    expect(compareMongoValues(undefined, value('1'))).toBeLessThan(0);
  });
});
