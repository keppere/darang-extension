import { describe, expect, it } from 'vitest';
import type * as ValueParser from 'tedious/lib/value-parser';
import { exactDecimal, installExactRead } from './mssqlExactRead';

installExactRead();
const { readValue } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- the module the driver's row parsers read from
  require('tedious/lib/value-parser') as typeof ValueParser;

function read(name: string, bytes: number[], scale?: number): unknown {
  // A byte before and after, as in a row.
  const buffer = Buffer.from([0xff, ...bytes, 0xff]);
  const metadata = { type: { name }, scale } as unknown as Parameters<typeof readValue>[2];
  const result = readValue(buffer, 1, metadata, {} as Parameters<typeof readValue>[3]);
  expect(result.offset).toBe(bytes.length + 1);
  return result.value;
}

/** `value` as the server sends it: little-endian in `length` bytes. */
const digits = (value: bigint, length: number) =>
  Array.from({ length }, (_, i) => Number((value >> BigInt(8 * i)) & 0xffn));
const decimal = (value: bigint, length: number, sign = 1) => [
  length + 1,
  sign,
  ...digits(value, length)
];
const moneyBytes = (units: bigint) => [...digits(units >> 32n, 4), ...digits(units, 4)];

describe('exactDecimal', () => {
  it.each([
    [1250n, 2, 12.5],
    [0n, 4, 0],
    [-5n, 0, -5],
    [1n, 1, 0.1],
    [-1n, 10, '-0.0000000001'],
    [12345678901234567890123456781234567891n, 10, '1234567890123456789012345678.1234567891'],
    [10n ** 24n, 0, '1000000000000000000000000'],
    [90071992547409931n, 1, '9007199254740993.1'],
    // As a number these print the same digits and are 100000000000000016 and 922337203685477.625.
    [100000000000000020n, 0, '100000000000000020'],
    [9223372036854776000n, 4, '922337203685477.6'],
    [9007199254740991n, 0, 9007199254740991]
  ])('reads %s with scale %s as %s', (unscaled, scale, expected) => {
    expect(exactDecimal(unscaled, scale)).toBe(expected);
  });
});

describe('what the driver reads', () => {
  it('has every digit of a decimal, of each length', () => {
    expect(read('DecimalN', decimal(1234n, 4), 2)).toBe(12.34);
    expect(read('NumericN', decimal(1234n, 8, 0), 2)).toBe(-12.34);
    expect(read('DecimalN', decimal(123456789012345678901234n, 12), 4)).toBe(
      '12345678901234567890.1234'
    );
    expect(read('DecimalN', decimal(10n ** 37n + 1n, 16, 0), 10)).toBe(
      '-1000000000000000000000000000.0000000001'
    );
    expect(read('DecimalN', [0], 2)).toBeNull();
  });

  it('has every digit of money', () => {
    expect(read('MoneyN', [8, ...moneyBytes(9223372036854775807n)])).toBe('922337203685477.5807');
    expect(read('MoneyN', [8, ...moneyBytes(-9223372036854775808n)])).toBe('-922337203685477.5808');
    expect(read('MoneyN', [4, ...digits(-12500n, 4)])).toBe(-1.25);
    expect(read('Money', moneyBytes(15000n))).toBe(1.5);
    expect(read('SmallMoney', digits(1n, 4))).toBe(0.0001);
  });

  it('keeps the offset of a datetimeoffset', () => {
    const time = digits(468007654321n, 5);
    const day = digits(BigInt(Date.UTC(2026, 0, 15) / 86_400_000 + 719162), 3);
    const value = read('DateTimeOffset', [10, ...time, ...day, ...digits(-300n, 2)], 7) as Date;
    expect(value.toISOString()).toBe('2026-01-15T13:00:00.765Z');
    expect((value as Date & { offsetMinutes?: number }).offsetMinutes).toBe(-300);
  });

  it('leaves the other types alone', () => {
    expect(read('Int', digits(7n, 4))).toBe(7);
  });
});
