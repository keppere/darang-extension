import { describe, it, expect } from 'vitest';
import { buildMysqlExportSelectList, formatUnixTimestampToUtc } from './exportSelectList';

describe('buildMysqlExportSelectList (D1, D4, D5, D6, D7)', () => {
  const q = (n: string) => `\`${n}\``;

  it('projects temporal, bigint, json and spatial types as text or expressions', () => {
    const cols = [
      { name: 'id', type: 'bigint unsigned' },
      { name: 'dt', type: 'datetime(6)' },
      { name: 'ts', type: 'timestamp(6)' },
      { name: 't', type: 'time(6)' },
      { name: 'd', type: 'date' },
      { name: 'y', type: 'year' },
      { name: 'b', type: 'bigint' },
      { name: 'j', type: 'json' },
      { name: 'pt', type: 'point' },
      { name: 'v', type: 'varchar(50)' },
      { name: 'c_inv', type: 'int' }
    ];
    const select = buildMysqlExportSelectList(cols, ['id'], q, 'sql');
    expect(select).toContain('CAST(`id` AS CHAR) AS `id`');
    expect(select).toContain('CAST(`dt` AS CHAR) AS `dt`');
    expect(select).toContain('UNIX_TIMESTAMP(`ts`) AS `ts`');
    expect(select).toContain('CAST(`t` AS CHAR) AS `t`');
    expect(select).toContain('CAST(`d` AS CHAR) AS `d`');
    expect(select).toContain('CAST(`y` AS CHAR) AS `y`');
    expect(select).toContain('CAST(`b` AS CHAR) AS `b`');
    expect(select).toContain('CAST(`j` AS CHAR) AS `j`');
    expect(select).toContain('ST_GeomFromWKB');
    expect(select).toContain('HEX(ST_AsBinary(`pt`))');
    expect(select).toContain('ST_SRID(`pt`)');
    expect(select).toContain('`v`');
    expect(select).toContain('`c_inv`');
  });

  it('widens FLOAT to a DOUBLE and reads BIT as an unsigned integer for SQL and live transfer', () => {
    const cols = [
      { name: 'f', type: 'float' },
      { name: 'fu', type: 'float unsigned' },
      { name: 'fz', type: 'float(7,3) unsigned zerofill' },
      { name: 'd', type: 'double' },
      { name: 'b1', type: 'bit(1)' },
      { name: 'b64', type: 'bit(64)' }
    ];
    for (const format of ['sql', 'connection'] as const) {
      const select = buildMysqlExportSelectList(cols, ['id'], q, format);
      // `* 1e0`, not `+ 0e0`: -0 + 0 is +0 in IEEE arithmetic
      expect(select).toContain('`f` * 1e0 AS `f`');
      expect(select).toContain('`fu` * 1e0 AS `fu`');
      expect(select).toContain('`fz` * 1e0 AS `fz`');
      expect(select).not.toContain('+ 0e0');
      expect(select).toContain(', `d`,');
      expect(select).toContain('CAST(`b1` AS UNSIGNED) AS `b1`');
      expect(select).toContain('CAST(`b64` AS UNSIGNED) AS `b64`');
    }
  });

  it('leaves FLOAT and BIT bare for csv and json', () => {
    const cols = [
      { name: 'f', type: 'float' },
      { name: 'b', type: 'bit(8)' }
    ];
    expect(buildMysqlExportSelectList(cols, [], q, 'csv')).toBe('`f`, `b`');
    expect(buildMysqlExportSelectList(cols, [], q, 'json')).toBe('`f`, `b`');
  });

  it('keeps bare identifier for spatial columns when format is csv or json', () => {
    const cols = [
      { name: 'id', type: 'int' },
      { name: 'pt', type: 'point' }
    ];
    const csvSelect = buildMysqlExportSelectList(cols, ['id'], q, 'csv');
    expect(csvSelect).toBe('`id`, `pt`');

    const jsonSelect = buildMysqlExportSelectList(cols, ['id'], q, 'json');
    expect(jsonSelect).toBe('`id`, `pt`');
  });
});

describe('MySQL TIMESTAMP handling and formatUnixTimestampToUtc', () => {
  const q = (n: string) => `\`${n}\``;

  it('projects TIMESTAMP columns as UNIX_TIMESTAMP(col) across formats', () => {
    const cols = [
      { name: 'id', type: 'int' },
      { name: 'ts', type: 'timestamp' },
      { name: 'ts6', type: 'timestamp(6)' }
    ];
    for (const fmt of ['sql', 'csv', 'json', 'connection'] as const) {
      const select = buildMysqlExportSelectList(cols, ['id'], q, fmt);
      expect(select).toContain('UNIX_TIMESTAMP(`ts`) AS `ts`');
      expect(select).toContain('UNIX_TIMESTAMP(`ts6`) AS `ts6`');
    }
  });

  it('formats epoch seconds to UTC wall-clock time preserving microseconds', () => {
    // 1712302200 is 2024-04-05 07:30:00 UTC
    expect(formatUnixTimestampToUtc('1712302200.123456')).toBe('2024-04-05 07:30:00.123456');
    expect(formatUnixTimestampToUtc('1712302200.000000')).toBe('2024-04-05 07:30:00.000000');
    expect(formatUnixTimestampToUtc(1712302200)).toBe('2024-04-05 07:30:00');
  });

  it('formats zero timestamp 0 and 0.000000 to 0000-00-00 00:00:00', () => {
    expect(formatUnixTimestampToUtc(0)).toBe('0000-00-00 00:00:00');
    expect(formatUnixTimestampToUtc('0')).toBe('0000-00-00 00:00:00');
    expect(formatUnixTimestampToUtc('0.000000')).toBe('0000-00-00 00:00:00');
  });

  it('handles null, empty, and already formatted values safely', () => {
    expect(formatUnixTimestampToUtc(null)).toBeNull();
    expect(formatUnixTimestampToUtc(undefined)).toBeNull();
    expect(formatUnixTimestampToUtc('')).toBeNull();
    expect(formatUnixTimestampToUtc('2024-04-05 07:30:00')).toBe('2024-04-05 07:30:00');
  });
});
