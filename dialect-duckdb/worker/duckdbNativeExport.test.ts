import { describe, expect, it } from 'vitest';
import { buildNativeExportStatement } from './duckdbNativeExport';

const path = process.platform === 'win32' ? 'C:\\out\\data' : '/out/data';

describe('buildNativeExportStatement', () => {
  it('copies a table to Parquet, CSV or JSON with its three-part name quoted', () => {
    const source = { kind: 'table', database: 'my db', schema: 'main', table: 'we"ird' } as const;
    expect(
      buildNativeExportStatement({ source, format: 'parquet', path: `${path}.parquet` })
    ).toEqual({
      kind: 'file',
      sql: `COPY (SELECT * FROM "my db"."main"."we""ird") TO '${path}.parquet' (FORMAT parquet, COMPRESSION zstd)`
    });
    expect(
      buildNativeExportStatement({ source, format: 'csv', path: `${path}.csv` }).sql
    ).toContain('(FORMAT csv, HEADER)');
    expect(
      buildNativeExportStatement({ source, format: 'json', path: `${path}.json` }).sql
    ).toContain('(FORMAT json, ARRAY true)');
  });

  it('doubles a quote in the path and never ends the string early', () => {
    const sql = buildNativeExportStatement({
      source: { kind: 'table', database: 'd', schema: 's', table: 't' },
      format: 'csv',
      path: `${path}'); DROP TABLE t; --.csv`
    }).sql;
    expect(sql).toContain(`'${path}''); DROP TABLE t; --.csv'`);
  });

  it('wraps one query, dropping its trailing semicolon', () => {
    const sql = buildNativeExportStatement({
      source: { kind: 'query', sql: 'SELECT a FROM t WHERE x = 1;\n' },
      format: 'csv',
      path: `${path}.csv`
    }).sql;
    expect(sql).toMatch(/^COPY \(SELECT a FROM t WHERE x = 1\) TO /);
  });

  it('refuses two statements and an empty query', () => {
    for (const sql of ['SELECT 1; DROP TABLE t', '  ']) {
      expect(() =>
        buildNativeExportStatement({
          source: { kind: 'query', sql },
          format: 'csv',
          path: `${path}.csv`
        })
      ).toThrow(/one query/);
    }
  });

  it('exports a database to a folder as Parquet or CSV only', () => {
    const source = { kind: 'database', database: 'sales' } as const;
    expect(buildNativeExportStatement({ source, format: 'parquet', path })).toEqual({
      kind: 'folder',
      sql: `EXPORT DATABASE "sales" TO '${path}' (FORMAT parquet, COMPRESSION zstd)`
    });
    expect(buildNativeExportStatement({ source, format: 'csv', path }).sql).toContain(
      '(FORMAT csv)'
    );
    expect(() => buildNativeExportStatement({ source, format: 'json', path })).toThrow(
      /Parquet or CSV/
    );
  });

  it('refuses a relative path, a NUL and an unknown format', () => {
    const source = { kind: 'database', database: 'd' } as const;
    expect(() => buildNativeExportStatement({ source, format: 'csv', path: 'out' })).toThrow(
      /absolute/
    );
    expect(() => buildNativeExportStatement({ source, format: 'csv', path: `${path}\0x` })).toThrow(
      /absolute/
    );
    expect(() => buildNativeExportStatement({ source, format: 'xml' as never, path })).toThrow(
      /Unknown export format/
    );
  });

  it('casts HUGEINT and UHUGEINT columns to VARCHAR for Parquet only', () => {
    const source = { kind: 'table', database: 'sales', schema: 'main', table: 'orders' } as const;
    const parquet = buildNativeExportStatement(
      { source, format: 'parquet', path: `${path}.parquet` },
      { hugeintColumns: ['id', 'amount'] }
    );
    expect(parquet.sql).toBe(
      `COPY (SELECT * REPLACE (CAST("id" AS VARCHAR) AS "id", CAST("amount" AS VARCHAR) AS "amount") FROM (SELECT * FROM "sales"."main"."orders")) TO '${path}.parquet' (FORMAT parquet, COMPRESSION zstd)`
    );

    const csv = buildNativeExportStatement(
      { source, format: 'csv', path: `${path}.csv` },
      { hugeintColumns: ['id', 'amount'] }
    );
    expect(csv.sql).toBe(
      `COPY (SELECT * FROM "sales"."main"."orders") TO '${path}.csv' (FORMAT csv, HEADER)`
    );
  });
});
