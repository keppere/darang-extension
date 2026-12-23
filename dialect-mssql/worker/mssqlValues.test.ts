import { describe, it, expect } from 'vitest';
import { exactTemporalValue, plainLargeNumber, wallClockToIso } from './mssqlValues';

function dateWithDelta(iso: string, delta: number): Date {
  const d = new Date(iso);
  Object.defineProperty(d, 'nanosecondsDelta', { enumerable: false, value: delta });
  return d;
}

describe('exactTemporalValue', () => {
  it('writes the stored wall clock, whatever the process time zone is', () => {
    const d = new Date('2026-01-31T10:20:30.000Z');
    expect(exactTemporalValue(d, 'datetime2', 0)).toBe('2026-01-31 10:20:30');
    expect(exactTemporalValue(d, 'date', undefined)).toBe('2026-01-31');
  });

  it('keeps all seven fractional digits of a datetime2(7)', () => {
    const d = dateWithDelta('2026-01-31T10:20:30.123Z', 4567 / 1e7);
    expect(exactTemporalValue(d, 'datetime2', 7)).toBe('2026-01-31 10:20:30.1234567');
    expect(exactTemporalValue(d, 'datetime2', 3)).toBe('2026-01-31 10:20:30.123');
  });

  it('shows time(n) as a time and datetimeoffset as the instant at +00:00', () => {
    const t = dateWithDelta('1970-01-01T23:59:59.999Z', 9999 / 1e7);
    expect(exactTemporalValue(t, 'time', 7)).toBe('23:59:59.9999999');
    const o = dateWithDelta('2026-01-31T03:20:30.123Z', 4567 / 1e7);
    expect(exactTemporalValue(o, 'datetimeoffset', 7)).toBe('2026-01-31 03:20:30.1234567 +00:00');
  });

  it('gives datetime three digits and smalldatetime none', () => {
    const d = new Date('2026-01-31T10:20:30.003Z');
    expect(exactTemporalValue(d, 'datetime', undefined)).toBe('2026-01-31 10:20:30.003');
    expect(exactTemporalValue(d, 'datetimen', undefined, 8)).toBe('2026-01-31 10:20:30.003');
    expect(exactTemporalValue(new Date('2026-01-31T10:21:00Z'), 'datetimen', undefined, 4)).toBe(
      '2026-01-31 10:21:00'
    );
  });

  it('leaves everything else alone', () => {
    expect(exactTemporalValue('x', 'datetime2', 7)).toBe('x');
    expect(exactTemporalValue(null, 'date', 0)).toBeNull();
    expect(exactTemporalValue(new Date(NaN), 'date', 0)).toBeInstanceOf(Date);
    expect(exactTemporalValue(new Date(0), 'varchar', 0)).toBeInstanceOf(Date);
  });
});

describe('plainLargeNumber', () => {
  it('writes a large decimal without an exponent, padding past the delivered digits', () => {
    expect(plainLargeNumber(1.2345678901234567e27, 'decimal')).toBe('1234567890123456700000000000');
    expect(plainLargeNumber(-5e20, 'numeric')).toBe('-500000000000000000000');
  });

  it('leaves ordinary numbers and other types untouched', () => {
    expect(plainLargeNumber(123.45, 'decimal')).toBe(123.45);
    expect(plainLargeNumber(1e20, 'float')).toBe(1e20);
    expect(plainLargeNumber('x', 'decimal')).toBe('x');
  });
});

describe('wallClockToIso', () => {
  it('gives undefined, not a RangeError, for a date that matches the shape but is not real', () => {
    expect(wallClockToIso('2026-13-45 25:99:99')).toBeUndefined();
  });

  it('reads exact wall-clock text as UTC, whatever the process time zone', () => {
    expect(wallClockToIso('2026-01-31 10:20:30.1234567')).toBe('2026-01-31T10:20:30.123Z');
    expect(wallClockToIso('2026-01-31 10:20:30')).toBe('2026-01-31T10:20:30.000Z');
  });
  it('accepts a Date and rejects junk', () => {
    expect(wallClockToIso(new Date('2026-01-31T10:20:30Z'))).toBe('2026-01-31T10:20:30.000Z');
    expect(wallClockToIso('nope')).toBeUndefined();
  });
});
