import { describe, expect, it } from 'vitest';
import { buildNativeImportStatement, detectImportFormat } from './duckdbNativeImport';

const dir = process.platform === 'win32' ? 'C:\\data\\' : '/data/';
const base = { database: 'my db', schema: 'main', table: 'we"ird', mode: 'create' } as const;

describe('detectImportFormat', () => {
  it.each([
    ['a.csv', 'csv'],
    ['a.TSV', 'csv'],
    ['a.txt', 'csv'],
    ['a.parquet', 'parquet'],
    ['a.pq', 'parquet'],
    ['a.json', 'json'],
    ['a.jsonl', 'json'],
    ['a.ndjson', 'json'],
    ['archive.csv.gz', null],
    ['noext', null],
    ['a.xlsx', null]
  ])('%s is %s', (name, format) => {
    expect(detectImportFormat(`${dir}${name}`)).toBe(format);
  });
});

describe('buildNativeImportStatement', () => {
  it('creates a table from a CSV, quoting the three-part name', () => {
    expect(buildNativeImportStatement({ ...base, path: `${dir}a.csv` })).toEqual({
      format: 'csv',
      sql: `CREATE TABLE "my db"."main"."we""ird" AS SELECT * FROM read_csv('${dir}a.csv')`
    });
  });

  it('appends by column name', () => {
    expect(
      buildNativeImportStatement({ ...base, mode: 'append', path: `${dir}a.parquet` }).sql
    ).toBe(
      `INSERT INTO "my db"."main"."we""ird" BY NAME SELECT * FROM read_parquet('${dir}a.parquet')`
    );
  });

  it('reads JSON and takes a tab delimiter for .tsv', () => {
    expect(buildNativeImportStatement({ ...base, path: `${dir}a.jsonl` }).sql).toContain(
      `read_json('${dir}a.jsonl')`
    );
    expect(buildNativeImportStatement({ ...base, path: `${dir}a.tsv` }).sql).toContain(
      `read_csv('${dir}a.tsv', delim = '\t')`
    );
  });

  it('uses the delimiter and format it is given, whatever the extension says', () => {
    const out = buildNativeImportStatement({
      ...base,
      path: `${dir}a.txt`,
      delimiter: ';',
      format: 'csv'
    });
    expect(out.sql).toContain(`read_csv('${dir}a.txt', delim = ';')`);
    expect(
      buildNativeImportStatement({ ...base, path: `${dir}a.dat`, format: 'parquet' }).format
    ).toBe('parquet');
  });

  it('doubles a quote in the path and in the delimiter, so neither can end the string', () => {
    const sql = buildNativeImportStatement({
      ...base,
      path: `${dir}o'); DROP TABLE t; --.csv`,
      delimiter: "'"
    }).sql;
    expect(sql).toContain(`'${dir}o''); DROP TABLE t; --.csv'`);
    expect(sql).toContain(`delim = ''''`);
  });

  it('refuses a relative path, an unknown extension, a long delimiter, a blank table and an unknown mode', () => {
    const ok = { ...base, path: `${dir}a.csv` };
    expect(() => buildNativeImportStatement({ ...ok, path: 'a.csv' })).toThrow(/absolute/);
    expect(() => buildNativeImportStatement({ ...ok, path: `${dir}a\0.csv` })).toThrow(/absolute/);
    expect(() => buildNativeImportStatement({ ...ok, path: `${dir}a.xlsx` })).toThrow(/file type/);
    expect(() => buildNativeImportStatement({ ...ok, delimiter: '||' })).toThrow(
      /single character/
    );
    expect(() => buildNativeImportStatement({ ...ok, table: '  ' })).toThrow(/name/);
    expect(() => buildNativeImportStatement({ ...ok, mode: 'replace' as never })).toThrow(/mode/);
  });
});
