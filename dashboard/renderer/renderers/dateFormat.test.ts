import { describe, it, expect } from 'vitest';
import {
  isDateLikeValue,
  formatDateAxisLabel,
  formatAxisCategoryValue,
  shortenLabel,
  toInstant
} from './dateFormat';

describe('isDateLikeValue', () => {
  it('treats a Date instance as date-like', () => {
    expect(isDateLikeValue(new Date('2026-07-09T09:10:03Z'))).toBe(true);
  });

  it('treats an invalid Date instance as not date-like', () => {
    expect(isDateLikeValue(new Date('not a date'))).toBe(false);
  });

  it('treats SQL-style date/datetime strings as date-like', () => {
    expect(isDateLikeValue('2026-07-09')).toBe(true);
    expect(isDateLikeValue('2026-07-09 09:10:03')).toBe(true);
    expect(isDateLikeValue('2026-07-09T09:10:03.000Z')).toBe(true);
  });

  it('does not misclassify ordinary text categories as dates', () => {
    expect(isDateLikeValue('USA')).toBe(false);
    expect(isDateLikeValue('active')).toBe(false);
    expect(isDateLikeValue('country-12')).toBe(false);
    expect(isDateLikeValue('42')).toBe(false);
  });
});

describe('formatDateAxisLabel', () => {
  const d = new Date('2026-07-09T09:10:03.000Z');

  it('never leaks the raw Date.toString() verbosity for the default (auto) format', () => {
    const formatted = formatDateAxisLabel(d, 'auto');
    expect(formatted).not.toContain('GMT');
    expect(formatted).not.toContain('Time)');
    expect(formatted.length).toBeLessThan(String(d).length);
  });

  it('formats the iso preset as an exact ISO string', () => {
    expect(formatDateAxisLabel(d, 'iso')).toBe(d.toISOString());
  });

  it('produces different output per preset', () => {
    const date = formatDateAxisLabel(d, 'date');
    const time = formatDateAxisLabel(d, 'time');
    const datetime = formatDateAxisLabel(d, 'datetime');
    expect(date).not.toBe(time);
    expect(datetime).not.toBe(date);
    expect(datetime).not.toBe(time);
  });
});

describe('formatAxisCategoryValue', () => {
  it('date-formats Date-like values instead of using raw String()', () => {
    const d = new Date('2026-07-09T09:10:03.000Z');
    const formatted = formatAxisCategoryValue(d, 'auto');
    expect(formatted).not.toBe(String(d));
    expect(formatted).not.toContain('GMT');
  });

  it('leaves plain text categories untouched', () => {
    expect(formatAxisCategoryValue('USA')).toBe('USA');
    expect(formatAxisCategoryValue('active')).toBe('active');
  });

  it('returns an empty string for null/undefined', () => {
    expect(formatAxisCategoryValue(null)).toBe('');
    expect(formatAxisCategoryValue(undefined)).toBe('');
  });
});

describe('toInstant', () => {
  it('reads what databases write, and a day alone as a day here', () => {
    expect(toInstant('2026-12-30 01:23:13.294781+00')).toBe(Date.UTC(2026, 11, 30, 1, 23, 13, 294));
    expect(toInstant('2026-12-30 01:23:13+05:30')).toBe(Date.UTC(2026, 11, 29, 19, 53, 13));
    expect(toInstant('2026-12-30')).toBe(new Date(2026, 11, 30).getTime());
    expect(toInstant('country-12')).toBeNull();
    expect(toInstant('infinity')).toBeNull();
    expect(toInstant(null)).toBeNull();
  });

  it('takes no day that is not in the calendar for an instant', () => {
    for (const day of ['2026-02-30', '2026-13-01', '2026-00-10']) {
      expect(toInstant(day)).toBeNull();
    }
  });
});

describe('shortenLabel', () => {
  it('cuts in the middle, so names with one beginning stay apart', () => {
    expect(shortenLabel('prod-us-east-1-worker-100')).toBe('prod-us-east…-worker-100');
    expect(shortenLabel('prod-us-east-1-worker-101')).toBe('prod-us-east…-worker-101');
    expect(shortenLabel('short')).toBe('short');
  });
});
