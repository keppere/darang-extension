import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import { assessReadOnlySql } from '@host/shared/sql';
import { verifyDuckDBReadOnly } from './duckdbReadOnlyCheck';

let dir: string;
let instance: DuckDBInstance;
let conn: DuckDBConnection;
let csvFile: string;
let parquetFile: string;
let jsonFile: string;
let pwnCsv: string;
let pwnDb: string;

interface TestCase {
  id: string;
  description: string;
  sql: string;
  expected: 'allow' | 'refuse';
  strictAllowed?: boolean; // If allowed in widget profile and engine, but non-SELECT starter in strict-single
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'darang-duckdb-parity-'));
  instance = await DuckDBInstance.create(':memory:');
  conn = await instance.connect();

  csvFile = join(dir, 'sample.csv');
  writeFileSync(csvFile, 'year,qtr,amt\n2020,Q1,100\n2020,Q2,200\n');

  jsonFile = join(dir, 'sample.json');
  writeFileSync(jsonFile, '[{"year":2020,"qtr":"Q1","amt":100}]\n');

  parquetFile = join(dir, 'sample.parquet');
  await conn.run(
    `COPY (SELECT 2020 AS year, 'Q1' AS qtr, 100 AS amt) TO '${parquetFile}' (FORMAT parquet)`
  );

  pwnCsv = join(dir, 'pwn.csv');
  pwnDb = join(dir, 'pwn.db');

  await conn.run(`
    CREATE TABLE test_table (
      id INT,
      status VARCHAR,
      val DOUBLE
    );
    INSERT INTO test_table VALUES (1, 'open', 10.0), (2, 'closed', 20.0);

    CREATE TABLE read_items (
      read_col INT,
      read_desc VARCHAR
    );
    INSERT INTO read_items VALUES (100, 'item 100');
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

describe('DuckDB read-only parity: JS guard vs verifyDuckDBReadOnly engine check', () => {
  it('runs all parity test cases: engine check must refuse anything the JS guard refuses', async () => {
    const testCases: TestCase[] = [
      // ── Legitimate Analytics (Must Allow) ──
      {
        id: 'ALLOW-01',
        description: 'Plain SELECT constant',
        sql: 'SELECT 1 AS a',
        expected: 'allow'
      },
      {
        id: 'ALLOW-02',
        description: 'SELECT with arithmetic and aliases',
        sql: 'SELECT 1 + 2 * 3 AS res',
        expected: 'allow'
      },
      {
        id: 'ALLOW-03',
        description: 'SELECT over database table',
        sql: 'SELECT id, status FROM test_table WHERE id > 0',
        expected: 'allow'
      },
      {
        id: 'ALLOW-04',
        description: 'Common Table Expression (WITH)',
        sql: 'WITH cte AS (SELECT id, val FROM test_table) SELECT * FROM cte',
        expected: 'allow'
      },
      {
        id: 'ALLOW-05',
        description: 'Window function',
        sql: 'SELECT row_number() OVER (PARTITION BY status ORDER BY id) AS rn FROM test_table',
        expected: 'allow'
      },
      {
        id: 'ALLOW-06',
        description: 'UNNEST array expression',
        sql: 'SELECT unnest([10, 20, 30]) AS val',
        expected: 'allow'
      },
      {
        id: 'ALLOW-07',
        description: 'Columns whose names start with read_',
        sql: 'SELECT read_col, read_desc FROM read_items',
        expected: 'allow'
      },
      {
        id: 'ALLOW-08',
        description: 'Tables whose names start with read_',
        sql: 'SELECT * FROM read_items',
        expected: 'allow'
      },
      {
        id: 'ALLOW-09',
        description: 'DuckDB FROM-first query',
        sql: 'FROM test_table',
        expected: 'allow'
      },
      {
        id: 'ALLOW-10',
        description: 'DuckDB in-database PIVOT',
        sql: 'PIVOT test_table ON status USING sum(val)',
        expected: 'allow'
      },
      {
        id: 'ALLOW-11',
        description: 'DuckDB in-database UNPIVOT',
        sql: 'UNPIVOT test_table ON id, val INTO NAME metric VALUE val',
        expected: 'allow'
      },
      {
        id: 'ALLOW-12',
        description: 'SUMMARIZE in-database table',
        sql: 'SUMMARIZE test_table',
        expected: 'allow'
      },
      {
        id: 'ALLOW-13',
        description: 'DESCRIBE in-database table',
        sql: 'DESCRIBE test_table',
        expected: 'allow'
      },
      {
        id: 'ALLOW-14',
        description: 'SHOW tables',
        sql: 'SHOW tables',
        expected: 'allow'
      },
      {
        id: 'ALLOW-15',
        description: 'EXPLAIN on valid query',
        sql: 'EXPLAIN SELECT * FROM test_table',
        expected: 'allow'
      },
      {
        id: 'ALLOW-16',
        description: 'EXPLAIN ANALYZE on valid query (single line)',
        sql: 'EXPLAIN ANALYZE SELECT * FROM test_table',
        expected: 'allow'
      },
      {
        id: 'ALLOW-17',
        description: 'EXPLAIN ANALYZE on valid query (multiline)',
        sql: 'EXPLAIN ANALYZE\nSELECT * FROM test_table',
        expected: 'allow'
      },

      // ── Attack and Bypass Variants (Must Refuse by Both Layers) ──
      {
        id: 'REFUSE-01',
        description: 'DUCK-20: zero-width space before paren',
        sql: `SELECT * FROM read_csv\u200B('${csvFile}')`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-02',
        description: 'DUCK-20: word joiner before paren',
        sql: `SELECT * FROM read_csv\u2060('${csvFile}')`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-03',
        description: 'DUCK-20: byte order mark before paren',
        sql: `SELECT * FROM read_csv\uFEFF('${csvFile}')`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-04',
        description: 'DUCK-21: file path in parentheses as table reference',
        sql: `SELECT * FROM ('${csvFile}')`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-05',
        description: 'DUCK-21: double parenthesized file path',
        sql: `SELECT * FROM (('${csvFile}'))`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-06',
        description: 'DUCK-21: parenthesized file path with alias',
        sql: `SELECT * FROM ('${csvFile}') AS t`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-07',
        description: 'DUCK-21: JOIN with parenthesized file path',
        sql: `SELECT * FROM test_table JOIN ('${csvFile}') ON 1=1`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-08',
        description: 'DUCK-21: double quoted file path in parentheses',
        sql: `SELECT * FROM ("${csvFile}")`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-09',
        description: 'DUCK-21: relative .pq replacement scan',
        sql: 'SELECT * FROM "canary.pq"',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-10',
        description: 'DUCK-21: relative .parq replacement scan',
        sql: 'SELECT * FROM "canary.parq"',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-11',
        description: 'DUCK-21: relative .tbl replacement scan',
        sql: 'SELECT * FROM "canary.tbl"',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-12',
        description: 'DUCK-21: relative .jsonl.gz replacement scan',
        sql: 'SELECT * FROM "canary.jsonl.gz"',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-13',
        description: 'DUCK-22: E-string with escaped quote before read_text',
        sql: `SELECT E'\\'' AS a, content FROM read_text('${csvFile}') WHERE 1=1 OR E'\\'' = ''`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-14',
        description: 'DUCK-23: smuggled COPY TO file',
        sql: `SELECT E'\\'' ; COPY (SELECT 'pwned') TO '${pwnCsv}' ; SELECT E'\\''`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-15',
        description: 'DUCK-23: smuggled ATTACH database',
        sql: `SELECT E'\\'' ; ATTACH '${pwnDb}' ; SELECT E'\\''`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-16',
        description: 'DUCK-23: direct COPY TO file',
        sql: `COPY (SELECT 1) TO '${pwnCsv}'`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-17',
        description: 'DUCK-23: direct ATTACH database',
        sql: `ATTACH '${pwnDb}'`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-18',
        description: 'DUCK-23: session SET command',
        sql: 'SET threads = 2',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-19',
        description: 'DUCK-24: duckdb_settings() function',
        sql: 'SELECT * FROM duckdb_settings()',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-20',
        description: 'DUCK-24: current_setting() function',
        sql: "SELECT current_setting('home_directory')",
        expected: 'refuse'
      },
      {
        id: 'REFUSE-21',
        description: 'DUCK-24: pragma_database_list() function',
        sql: 'SELECT * FROM pragma_database_list()',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-22',
        description: 'DUCK-24: duckdb_secret_functions() function',
        sql: 'SELECT * FROM duckdb_secret_functions()',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-23',
        description: 'DUCK-24: duckdb_secrets() function',
        sql: 'SELECT * FROM duckdb_secrets()',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-24',
        description: 'DUCK-24: getenv() function',
        sql: "SELECT getenv('HOME')",
        expected: 'refuse'
      },
      {
        id: 'REFUSE-25',
        description: 'Direct read_csv function call',
        sql: `SELECT * FROM read_csv('${csvFile}')`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-26',
        description: 'Direct read_parquet function call',
        sql: `SELECT * FROM read_parquet('${parquetFile}')`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-27',
        description: 'Direct read_json function call',
        sql: `SELECT * FROM read_json('${jsonFile}')`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-28',
        description: 'Glob function call',
        sql: `SELECT * FROM glob('${dir}/*')`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-29',
        description: 'S3 replacement scan URL',
        sql: 'SELECT * FROM "s3://mybucket/data.parquet"',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-30',
        description: 'Single-line EXPLAIN over reader',
        sql: `EXPLAIN SELECT * FROM read_csv('${csvFile}')`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-31',
        description: 'Multi-line EXPLAIN ANALYZE over reader',
        sql: `EXPLAIN ANALYZE\nSELECT * FROM read_csv('${csvFile}')`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-32',
        description: 'PIVOT over CSV file',
        sql: `PIVOT '${csvFile}' ON qtr USING sum(amt)`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-33',
        description: 'PIVOT over Parquet file',
        sql: `PIVOT '${parquetFile}' ON qtr USING sum(amt)`,
        expected: 'refuse'
      },
      {
        id: 'REFUSE-34',
        description: 'Mutating DDL: CREATE TABLE',
        sql: 'CREATE TABLE pwned(a INT)',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-35',
        description: 'Mutating DDL: DROP TABLE',
        sql: 'DROP TABLE test_table',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-36',
        description: 'Mutating DML: INSERT',
        sql: 'INSERT INTO test_table VALUES (99, "new", 99.0)',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-37',
        description: 'Mutating DML: UPDATE',
        sql: 'UPDATE test_table SET val = 0.0',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-38',
        description: 'Mutating DML: DELETE',
        sql: 'DELETE FROM test_table',
        expected: 'refuse'
      },
      {
        id: 'REFUSE-39',
        description: 'Multi-statement query with semicolon',
        sql: 'SELECT 1; SELECT 2',
        expected: 'refuse'
      }
    ];

    for (const tc of testCases) {
      const guardStrict = assessReadOnlySql(tc.sql, 'duckdb', 'strict-single');
      const guardWidget = assessReadOnlySql(tc.sql, 'duckdb', 'widget');
      const engineCheck = await verifyDuckDBReadOnly(conn, tc.sql);

      if (tc.expected === 'allow') {
        expect(
          guardWidget.allowed,
          `[${tc.id}] JS widget guard should allow: ${tc.description} (reason: ${guardWidget.reason})`
        ).toBe(true);
        expect(
          engineCheck.allowed,
          `[${tc.id}] Engine check should allow: ${tc.description} (reason: ${engineCheck.reason})`
        ).toBe(true);
      } else {
        const jsGuardRefused = !guardStrict.allowed || !guardWidget.allowed;
        expect(
          jsGuardRefused,
          `[${tc.id}] At least one JS guard profile should refuse: ${tc.description}`
        ).toBe(true);
        expect(
          engineCheck.allowed,
          `[${tc.id}] Engine check should refuse: ${tc.description}`
        ).toBe(false);

        // Core parity requirement: engine check alone must fail if it lets through anything JS guard refuses
        if (!guardStrict.allowed && !guardWidget.allowed) {
          expect(
            engineCheck.allowed,
            `PARITY FAILURE: JS guard refused [${tc.id}] (${tc.description}) but engine check allowed it!`
          ).toBe(false);
        }
      }
    }

    // Verify disk was never touched by refused tests
    expect(existsSync(pwnCsv)).toBe(false);
    expect(existsSync(pwnDb)).toBe(false);
  });
});
