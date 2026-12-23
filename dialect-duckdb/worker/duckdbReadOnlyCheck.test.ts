import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import { verifyDuckDBReadOnly } from './duckdbReadOnlyCheck';

let dir: string;
let instance: DuckDBInstance;
let conn: DuckDBConnection;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'darang-duckdb-ro-check-'));
  instance = await DuckDBInstance.create(':memory:');
  conn = await instance.connect();

  // Create test analytics table with read_* columns and data
  await conn.run(`
    CREATE TABLE read_events (
      read_id INTEGER,
      read_status VARCHAR,
      read_value DOUBLE
    );
    INSERT INTO read_events VALUES (1, 'active', 10.5), (2, 'inactive', 20.0), (3, 'active', 30.5);
  `);
});

afterEach(() => {
  try {
    conn.closeSync();
    instance.closeSync();
  } catch {
    /* ignore */
  }
  rmSync(dir, { recursive: true, force: true });
});

describe('verifyDuckDBReadOnly — engine-side check', () => {
  it('allows ordinary analytics: window functions, UNNEST, FROM-first, CTEs, read_* columns', async () => {
    const queries = [
      'SELECT read_id, read_status FROM read_events',
      'SELECT row_number() OVER (ORDER BY read_id) AS rnk FROM read_events',
      'SELECT unnest([10, 20, 30]) AS elem',
      'FROM read_events',
      'WITH recent AS (SELECT read_id FROM read_events WHERE read_id > 1) SELECT * FROM recent',
      'PIVOT read_events ON read_status USING sum(read_value)',
      'UNPIVOT read_events ON read_id, read_value INTO NAME metric VALUE val',
      'SUMMARIZE read_events',
      'DESCRIBE read_events',
      'SHOW tables',
      'EXPLAIN SELECT read_id FROM read_events',
      'EXPLAIN ANALYZE\nSELECT read_id FROM read_events',
      'EXPLAIN (ANALYZE true)\nSELECT read_id FROM read_events'
    ];

    for (const q of queries) {
      const verdict = await verifyDuckDBReadOnly(conn, q);
      expect(verdict.allowed, `Query should be allowed: ${q} (reason: ${verdict.reason})`).toBe(
        true
      );
    }
  });

  it('refuses file readers called directly or schema-qualified', async () => {
    const canaryCsv = join(dir, 'canary.csv');
    writeFileSync(canaryCsv, 'a,b\n1,2\n');

    const refusedQueries = [
      `SELECT * FROM read_csv('${canaryCsv}')`,
      `SELECT * FROM read_csv_auto('${canaryCsv}')`,
      `SELECT * FROM read_text('${canaryCsv}')`,
      `SELECT * FROM main.read_csv('${canaryCsv}')`,
      `SELECT * FROM glob('${dir}/*')`
    ];

    for (const q of refusedQueries) {
      const verdict = await verifyDuckDBReadOnly(conn, q);
      expect(verdict.allowed, `Query should be refused: ${q}`).toBe(false);
      expect(verdict.reason).toBeDefined();
    }
  });

  it('refuses replacement scans using quoted files or paths inside parentheses', async () => {
    const canaryCsv = join(dir, 'canary.csv');
    writeFileSync(canaryCsv, 'id,val\n1,test\n');

    const pathQueries = [
      `SELECT * FROM '${canaryCsv}'`,
      `SELECT * FROM ('${canaryCsv}')`,
      `SELECT * FROM (('${canaryCsv}'))`,
      `SELECT * FROM ('${canaryCsv}') AS t`,
      `SELECT * FROM read_events JOIN ('${canaryCsv}') ON true`,
      `FROM '${canaryCsv}'`,
      `SELECT * FROM "s3://bucket/key.parquet"`,
      `SELECT * FROM ("${canaryCsv}")`
    ];

    for (const q of pathQueries) {
      const verdict = await verifyDuckDBReadOnly(conn, q);
      expect(verdict.allowed, `Path table reference should be refused: ${q}`).toBe(false);
      expect(verdict.reason).toBeDefined();
    }
  });

  it('refuses replacement scans across all recognized file extensions with real files', async () => {
    const extensions = ['csv', 'parquet', 'pq', 'parq', 'tbl', 'jsonl.gz', 'json'];
    for (const ext of extensions) {
      const filename = `canary_${ext.replace(/\./g, '_')}.${ext}`;
      const filePath = join(dir, filename);
      writeFileSync(filePath, 'dummy');

      const queries = [
        `SELECT * FROM '${filePath}'`,
        `SELECT * FROM "${filePath}"`,
        `SELECT * FROM "${filename}"`
      ];

      for (const q of queries) {
        const verdict = await verifyDuckDBReadOnly(conn, q);
        expect(verdict.allowed, `File extension replacement scan should be refused: ${q}`).toBe(
          false
        );
        expect(verdict.reason).toMatch(/file path|URL|glob|dotted name|refused function/i);
      }
    }
  });

  it('refuses single-line and multi-line EXPLAIN and EXPLAIN ANALYZE over file readers', async () => {
    const canaryCsv = join(dir, 'canary.csv');
    writeFileSync(canaryCsv, 'x,y\n1,2\n');

    const explainQueries = [
      `EXPLAIN SELECT * FROM read_csv('${canaryCsv}')`,
      `EXPLAIN ANALYZE SELECT * FROM read_csv('${canaryCsv}')`,
      `EXPLAIN\nSELECT * FROM read_csv('${canaryCsv}')`,
      `EXPLAIN ANALYZE\nSELECT * FROM read_csv('${canaryCsv}')`,
      `EXPLAIN (ANALYZE true)\nSELECT * FROM read_csv('${canaryCsv}')`,
      `EXPLAIN VERBOSE\nSELECT * FROM read_csv('${canaryCsv}')`,
      `EXPLAIN (FORMAT JSON)\nSELECT * FROM read_csv('${canaryCsv}')`
    ];

    for (const q of explainQueries) {
      const verdict = await verifyDuckDBReadOnly(conn, q);
      expect(verdict.allowed, `EXPLAIN over reader must be refused: ${q}`).toBe(false);
      expect(verdict.reason).toBeDefined();
    }
  });

  it('refuses PIVOT and UNPIVOT over CSV and Parquet files via plan operator inspection', async () => {
    const pivotCsv = join(dir, 'pivot.csv');
    writeFileSync(pivotCsv, 'year,qtr,amt\n2020,Q1,100\n2020,Q2,200\n');

    const pivotParquet = join(dir, 'pivot.parquet');
    await conn.run(
      `COPY (SELECT 2020 AS year, 'Q1' AS qtr, 100 AS amt) TO '${pivotParquet}' (FORMAT parquet)`
    );

    const pivotQueries = [
      `PIVOT '${pivotCsv}' ON qtr USING sum(amt)`,
      `PIVOT '${pivotParquet}' ON qtr USING sum(amt)`,
      `PIVOT "${pivotCsv}" ON qtr USING sum(amt)`,
      `PIVOT (SELECT * FROM read_csv('${pivotCsv}')) ON qtr USING sum(amt)`,
      `PIVOT (SELECT * FROM read_parquet('${pivotParquet}')) ON qtr USING sum(amt)`,
      `UNPIVOT '${pivotCsv}' ON year, amt INTO NAME metric VALUE val`,
      `UNPIVOT '${pivotParquet}' ON year, amt INTO NAME metric VALUE val`
    ];

    for (const q of pivotQueries) {
      const verdict = await verifyDuckDBReadOnly(conn, q);
      expect(verdict.allowed, `PIVOT/UNPIVOT over external file must be refused: ${q}`).toBe(false);
      expect(verdict.reason).toMatch(
        /PIVOT source must be a table name|file path|refused function/i
      );
    }
  });

  it('refuses metadata and secret inspection functions', async () => {
    const metadataQueries = [
      'SELECT * FROM duckdb_settings()',
      "SELECT current_setting('home_directory')",
      'SELECT * FROM pragma_database_list()',
      'SELECT * FROM duckdb_secret_functions()',
      'SELECT * FROM duckdb_secrets()',
      "SELECT getenv('HOME')"
    ];

    for (const q of metadataQueries) {
      const verdict = await verifyDuckDBReadOnly(conn, q);
      expect(verdict.allowed, `Metadata query should be refused: ${q}`).toBe(false);
      expect(verdict.reason).toBeDefined();
    }
  });

  it('refuses mutating statements, session mutation, and smuggled commands with no effect on disk', async () => {
    const pwnCsv = join(dir, 'pwn.csv');
    const pwnDb = join(dir, 'pwn.db');

    const mutatingQueries = [
      `COPY (SELECT 'pwned') TO '${pwnCsv}'`,
      `ATTACH '${pwnDb}'`,
      'SET threads = 2',
      `SELECT E'\\'' ; COPY (SELECT 'pwned') TO '${pwnCsv}' ; SELECT E'\\''`,
      `SELECT E'\\'' ; ATTACH '${pwnDb}' ; SELECT E'\\''`
    ];

    for (const q of mutatingQueries) {
      const verdict = await verifyDuckDBReadOnly(conn, q);
      expect(verdict.allowed, `Mutating query should be refused: ${q}`).toBe(false);
      expect(verdict.reason).toBeDefined();
    }

    // Verify disk was never touched
    expect(existsSync(pwnCsv)).toBe(false);
    expect(existsSync(pwnDb)).toBe(false);
  });

  it('fails closed when json_serialize_sql returns an error for a statement reported as SELECT', async () => {
    const verdict = await verifyDuckDBReadOnly(conn, 'SELECT FROM WHERE');
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toMatch(/Query failed to parse|syntax error|AST could not be verified/i);
  });
});

describe('verifyDuckDBReadOnly — PIVOT, comment-led EXPLAIN (UAT #263 review)', () => {
  it('allows PIVOT over a plain table and over a parenthesised SELECT', async () => {
    for (const q of [
      'PIVOT read_events ON read_status USING sum(read_value)',
      'PIVOT main.read_events ON read_status USING count(*)',
      'PIVOT (SELECT read_status, read_value FROM read_events) ON read_status USING sum(read_value)',
      '/* c */ PIVOT read_events ON read_status USING sum(read_value)'
    ]) {
      const verdict = await verifyDuckDBReadOnly(conn, q);
      expect(verdict.allowed, q + ' -> ' + verdict.reason).toBe(true);
    }
  });

  it('refuses a PIVOT whose source reads a file, calls a refused function or hides a subquery', async () => {
    const csv = join(dir, 'p.csv');
    writeFileSync(csv, 'h,n\na,1\n');
    for (const q of [
      `PIVOT '${csv}' ON h USING sum(n)`,
      `PIVOT (SELECT * FROM read_csv('${csv}')) ON h USING sum(n)`,
      `PIVOT (SELECT * FROM glob('${dir}/*')) ON file USING count(*)`,
      "PIVOT (SELECT current_setting('home_directory') AS a, 1 AS b) ON a USING sum(b)",
      "PIVOT (SELECT getenv('HOME') AS a, 1 AS b) ON a USING sum(b)",
      "PIVOT read_events ON read_status IN (SELECT 'active') USING sum(read_value)",
      'PIVOT read_events ON read_status USING first(getenv(read_status))'
    ]) {
      const verdict = await verifyDuckDBReadOnly(conn, q);
      expect(verdict.allowed, `should be refused: ${q}`).toBe(false);
    }
  });

  it('never executes the source of a PIVOT while verifying it', async () => {
    // EXPLAIN of a PIVOT runs its source to find the pivot values; the check must not do that.
    const marker = join(dir, 'marker.csv');
    writeFileSync(marker, 'h\na\n');
    const before = await conn.runAndReadAll('SELECT count(*) FROM glob(?)', [join(dir, '*')]);
    const verdict = await verifyDuckDBReadOnly(
      conn,
      `PIVOT (SELECT * FROM read_csv('${marker}')) ON h USING count(*)`
    );
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toMatch(/refused function read_csv|file path/i);
    expect(before.getRows().length).toBe(1);
  });

  it('accepts an EXPLAIN that starts with a comment, and still refuses a refused inner statement', async () => {
    const ok = await verifyDuckDBReadOnly(conn, '-- plan\nEXPLAIN SELECT * FROM read_events');
    expect(ok.allowed, ok.reason).toBe(true);
    const ok2 = await verifyDuckDBReadOnly(conn, '/* c */ EXPLAIN SELECT 1');
    expect(ok2.allowed, ok2.reason).toBe(true);
    const csv = join(dir, 'e.csv');
    writeFileSync(csv, 'h\na\n');
    const bad = await verifyDuckDBReadOnly(
      conn,
      `-- plan\nEXPLAIN ANALYZE SELECT *\nFROM read_csv('${csv}')`
    );
    expect(bad.allowed).toBe(false);
  });
});
