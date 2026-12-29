import { describe, expect, it } from 'vitest';
import { types } from 'pg';
import { pgTemporalKind, pgUserQueryTypes } from './pgValues';

describe('pgUserQueryTypes', () => {
  it('delivers timestamp and date as the exact server text', () => {
    const ts = pgUserQueryTypes.getTypeParser(1114, 'text');
    const d = pgUserQueryTypes.getTypeParser(1082, 'text');
    expect(ts('2026-03-08 02:30:00.123456')).toBe('2026-03-08 02:30:00.123456');
    expect(d('2026-10-17')).toBe('2026-10-17');
    expect(ts('infinity')).toBe('infinity');
    expect(d('0044-03-15 BC')).toBe('0044-03-15 BC');
  });

  it('delivers interval, and interval[], as the server text, not a PostgresInterval object', () => {
    const iv = pgUserQueryTypes.getTypeParser(1186, 'text');
    expect(iv('1 year 2 mons 3 days 04:05:06')).toBe('1 year 2 mons 3 days 04:05:06');
    expect(iv('-00:00:01.5')).toBe('-00:00:01.5');
    // The driver default builds an object, which the grid printed as "[object Object]".
    expect(typeof types.getTypeParser(1186, 'text')('1 day')).toBe('object');
    const arr = pgUserQueryTypes.getTypeParser(1187, 'text');
    expect(arr('{"1 day","02:00:00"}')).toEqual(['1 day', '02:00:00']);
  });

  it.each([
    ['numeric[]', 1231, '{1.10,12345678901234567890.5}', ['1.10', '12345678901234567890.5']],
    ['timestamp[]', 1115, '{"2026-03-08 02:30:00.123456"}', ['2026-03-08 02:30:00.123456']],
    ['timestamptz[]', 1185, '{"2026-02-03 04:05:06.123456+07"}', ['2026-02-03 04:05:06.123456+07']],
    ['date[]', 1182, '{2026-10-17,NULL}', ['2026-10-17', null]],
    [
      'jsonb[]',
      3807,
      '{"{\\"n\\": 12345678901234567890}",NULL}',
      ['{"n": 12345678901234567890}', null]
    ]
  ])('delivers the elements of %s exactly', (_type, oid, text, elements) => {
    expect(pgUserQueryTypes.getTypeParser(oid, 'text')(text)).toEqual(elements);
  });

  it.each([
    ['timestamptz', 1184, '2026-10-17 09:00:00.123456+07'],
    ['json', 114, '{"n": 1.10, "n": 2}'],
    ['jsonb', 3802, '{"n": 12345678901234567890}'],
    ['the JSON value null', 3802, 'null']
  ])('delivers %s as the server text', (_type, oid, text) => {
    expect(pgUserQueryTypes.getTypeParser(oid, 'text')(text)).toBe(text);
  });

  it('keeps the driver default for every other type', () => {
    expect(pgUserQueryTypes.getTypeParser(23, 'text')('42')).toBe(42);
  });
});

describe('pgTemporalKind', () => {
  it('classifies the date/time OIDs', () => {
    expect(pgTemporalKind(1184)).toBe('instant');
    expect(pgTemporalKind(1114)).toBe('wallclock');
    expect(pgTemporalKind(1082)).toBe('date');
    expect(pgTemporalKind(1083)).toBe('time');
    expect(pgTemporalKind(1266)).toBe('time');
    expect(pgTemporalKind(23)).toBeUndefined();
    expect(pgTemporalKind(undefined)).toBeUndefined();
  });
});
