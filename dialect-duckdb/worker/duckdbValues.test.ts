import { describe, it, expect } from 'vitest';
import {
  bindParameters,
  formatInstantUtc,
  formatInterval,
  normalizeBigint,
  rowsToObjects
} from './duckdbValues';

describe('normalizeBigint', () => {
  it('is a number inside ±(2^53−1) and exact digits outside', () => {
    expect(normalizeBigint(0n)).toBe(0);
    expect(normalizeBigint(9007199254740991n)).toBe(9007199254740991);
    expect(normalizeBigint(-9007199254740991n)).toBe(-9007199254740991);
    expect(normalizeBigint(9007199254740992n)).toBe('9007199254740992');
    expect(normalizeBigint(-9007199254740992n)).toBe('-9007199254740992');
    expect(normalizeBigint(170141183460469231731687303715884105727n)).toBe(
      '170141183460469231731687303715884105727'
    );
  });
});

describe('formatInterval', () => {
  it('prints years, months, days and the time part the way DuckDB does', () => {
    expect(formatInterval(0, 0, 0n)).toBe('00:00:00');
    expect(formatInterval(12, 2, 10_800_000_000n)).toBe('1 year 2 days 03:00:00');
    expect(formatInterval(14, 0, 0n)).toBe('1 year 2 months');
    expect(formatInterval(1, 1, 0n)).toBe('1 month 1 day');
    expect(formatInterval(0, 0, -5_400_000_000n)).toBe('-01:30:00');
    expect(formatInterval(0, 0, 1_500_000n)).toBe('00:00:01.5');
    expect(formatInterval(0, 0, 1n)).toBe('00:00:00.000001');
    expect(formatInterval(-12, -3, 0n)).toBe('-1 year -3 days');
  });
});

describe('rowsToObjects', () => {
  it('keys each row by the column names', () => {
    expect(
      rowsToObjects(
        [
          [1, 'a'],
          [2, 'b']
        ],
        ['id', 'name']
      )
    ).toEqual([
      { id: 1, name: 'a' },
      { id: 2, name: 'b' }
    ]);
  });
});

describe('bindParameters', () => {
  function recorder() {
    const calls: Array<[string, number, unknown]> = [];
    const rec = (name: string) => (i: number, v?: unknown) => calls.push([name, i, v]);
    return {
      calls,
      prepared: {
        bindNull: (i: number) => calls.push(['null', i, undefined]),
        bindBoolean: rec('boolean'),
        bindInteger: rec('integer'),
        bindBigInt: rec('bigint'),
        bindHugeInt: rec('hugeint'),
        bindDouble: rec('double'),
        bindVarchar: rec('varchar'),
        bindBlob: rec('blob')
      }
    };
  }

  it('chooses the narrowest exact DuckDB type for each JS value, 1-based', () => {
    const { calls, prepared } = recorder();
    const bytes = new Uint8Array([1, 2]);
    bindParameters(prepared, [
      null,
      undefined,
      true,
      5,
      2_147_483_648,
      4.5,
      -3000000000,
      9007199254740993n,
      2n ** 70n,
      'x',
      bytes,
      new Date('2024-01-02T03:04:05Z'),
      { a: 1 }
    ]);
    expect(calls).toEqual([
      ['null', 1, undefined],
      ['null', 2, undefined],
      ['boolean', 3, true],
      ['integer', 4, 5],
      ['bigint', 5, 2147483648n],
      ['double', 6, 4.5],
      ['bigint', 7, -3000000000n],
      ['bigint', 8, 9007199254740993n],
      ['hugeint', 9, 2n ** 70n],
      ['varchar', 10, 'x'],
      ['blob', 11, bytes],
      ['varchar', 12, '2024-01-02T03:04:05.000Z'],
      ['varchar', 13, '{"a":1}']
    ]);
  });
});

describe('formatInstantUtc', () => {
  it('prints an instant in UTC with the fraction DuckDB prints, whatever the machine zone is', () => {
    expect(formatInstantUtc(1709202896000000n, 1_000_000n)).toBe('2024-02-29 10:34:56+00');
    expect(formatInstantUtc(1709202896123456n, 1_000_000n)).toBe('2024-02-29 10:34:56.123456+00');
    expect(formatInstantUtc(1709202896500000n, 1_000_000n)).toBe('2024-02-29 10:34:56.5+00');
    expect(formatInstantUtc(1709202896123456789n, 1_000_000_000n)).toBe(
      '2024-02-29 10:34:56.123456789+00'
    );
  });

  it('handles instants before 1970 and leaves infinity and out-of-range years to the driver', () => {
    expect(formatInstantUtc(-1n, 1_000_000n)).toBe('1969-12-31 23:59:59.999999+00');
    expect(formatInstantUtc(-86_400_000_000n, 1_000_000n)).toBe('1969-12-31 00:00:00+00');
    expect(formatInstantUtc(9223372036854775807n, 1_000_000n)).toBeNull();
    expect(formatInstantUtc(-9223372036854775807n, 1_000_000n)).toBeNull();
  });
});
