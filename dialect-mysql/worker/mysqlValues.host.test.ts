import { describe, expect, it } from 'vitest';
import {
  CHANGES_SESSION_TIME_ZONE,
  mysqlTemporalKind,
  resolveMysqlSessionZone,
  userQueryOptions
} from './mysqlValues';

describe('mysqlTemporalKind', () => {
  it('classifies the date/time type names', () => {
    expect(mysqlTemporalKind('TIMESTAMP')).toBe('instant');
    expect(mysqlTemporalKind('DATETIME')).toBe('wallclock');
    expect(mysqlTemporalKind('DATE')).toBe('date');
    expect(mysqlTemporalKind('TIME')).toBe('time');
    expect(mysqlTemporalKind('VARCHAR')).toBeUndefined();
    expect(mysqlTemporalKind('YEAR')).toBeUndefined();
  });
});

describe('resolveMysqlSessionZone', () => {
  it('keeps an offset or a named zone', () => {
    expect(resolveMysqlSessionZone('+07:00', 'UTC')).toBe('+07:00');
    expect(resolveMysqlSessionZone('Asia/Tokyo', 'UTC')).toBe('Asia/Tokyo');
  });

  it('defers SYSTEM to the server OS zone', () => {
    expect(resolveMysqlSessionZone('SYSTEM', 'UTC')).toBe('UTC');
    expect(resolveMysqlSessionZone('system', 'ICT')).toBe('ICT');
    expect(resolveMysqlSessionZone('SYSTEM', '')).toBeUndefined();
  });

  it('gives nothing for a missing value', () => {
    expect(resolveMysqlSessionZone(null, 'UTC')).toBeUndefined();
    expect(resolveMysqlSessionZone('', 'UTC')).toBeUndefined();
  });
});

describe('CHANGES_SESSION_TIME_ZONE', () => {
  it.each([
    "SET time_zone = '+00:00'",
    "set SESSION time_zone='Asia/Tokyo'",
    "SET @@session.time_zone = 'UTC'",
    "SET GLOBAL time_zone = 'UTC'",
    "SET NAMES utf8mb4, time_zone = '+01:00'"
  ])('matches %s', sql => {
    expect(CHANGES_SESSION_TIME_ZONE.test(sql)).toBe(true);
  });

  it.each(['SELECT * FROM time_zone_name', 'SELECT @@session.time_zone'])('ignores %s', sql => {
    expect(CHANGES_SESSION_TIME_ZONE.test(sql)).toBe(false);
  });
});

describe('a geometry this cannot read', () => {
  it('is its bytes, and the other rows of the result still come', () => {
    const { typeCast } = userQueryOptions(new Set());
    const cut = Buffer.from([0, 0, 0, 0, 1, 2]);
    const field = { type: 'GEOMETRY', buffer: () => cut };
    expect(typeCast(field as unknown as Parameters<typeof typeCast>[0], () => null)).toBe(cut);
  });
});
