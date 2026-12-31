import { describe, expect, it } from 'vitest';
import { formatNumber, rowCountText } from './formatNumber';

const local = (n: number, digits: number) =>
  n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });

describe('formatNumber', () => {
  it('writes the number as it is when no decimals are chosen', () => {
    expect(formatNumber(6000, undefined, undefined)).toBe((6000).toLocaleString());
    expect(formatNumber(58, 'none', undefined)).toBe('58');
  });

  it('keeps the thousands separator with chosen decimals', () => {
    expect(formatNumber(6000, 'none', 2)).toBe(local(6000, 2));
    expect(formatNumber(1234567.891, undefined, 1)).toBe(local(1234567.891, 1));
    expect(formatNumber(6000, undefined, 0)).toBe(local(6000, 0));
  });

  it('writes a unit', () => {
    expect(formatNumber(58, 'percent', 0)).toBe('58%');
  });
});

describe('rowCountText', () => {
  it('says one row in the singular', () => {
    expect(rowCountText(1)).toBe('1 row');
    expect(rowCountText(0)).toBe('0 rows');
    expect(rowCountText(12000)).toBe(`${(12000).toLocaleString()} rows`);
  });
});
