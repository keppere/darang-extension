import { describe, it, expect } from 'vitest';
import { isDateLikeValue, formatDateAxisLabel, formatAxisCategoryValue } from './dateFormat';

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
