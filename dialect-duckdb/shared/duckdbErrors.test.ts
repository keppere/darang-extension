import { describe, it, expect } from 'vitest';
import { classifyDuckdbMessage, toDuckdbError, duckdbError } from './duckdbErrors';

// The messages are the ones DuckDB 2.0.0 produced in the Phase 0 spike.
describe('classifyDuckdbMessage', () => {
  it.each([
    ['INTERRUPT Error: Interrupted!', 'ECANCEL'],
    [
      'IO Error: Could not set lock on file "/x/a.duckdb": Conflicting lock is held in /usr/bin/node (PID 1288). See also https://duckdb.org/docs/current/connect/concurrency',
      'DUCKDB_LOCKED'
    ],
    [
      'IO Error: The file "/x/g.duckdb" exists, but it is not a valid DuckDB database file!',
      'DUCKDB_NOT_A_DATABASE'
    ],
    [
      'IO Error: Cannot open database "/x/n.duckdb" in read-only mode: database does not exist',
      'DUCKDB_NOT_FOUND'
    ],
    ['IO Error: Cannot open file "/nope/x.duckdb": No such file or directory', 'DUCKDB_NOT_FOUND'],
    [
      'Data Corruption Error: Corrupt database file: computed checksum 1 does not match stored checksum 2',
      'DUCKDB_CORRUPT'
    ],
    ['IO Error: The file was created with a newer version of DuckDB.', 'DUCKDB_NEWER_VERSION'],
    ['Parser Error: syntax error at or near "selec"', 'DUCKDB_PARSER'],
    // The driver's stream() wraps a parse failure.
    [
      'Failed to extract statements: Parser Error: syntax error at or near "selec"',
      'DUCKDB_PARSER'
    ],
    ['Catalog Error: Table with name nope does not exist!', 'DUCKDB_CATALOG'],
    ['Binder Error: table "z" has 1 columns but 3 values were supplied', 'DUCKDB_BINDER'],
    ['Conversion Error: Could not convert string', 'DUCKDB_CONVERSION'],
    ['Dependency Error: Cannot alter entry "p"', 'DUCKDB_DEPENDENCY'],
    ['Invalid Input Error: Cannot execute statement', 'DUCKDB_INVALID_INPUT'],
    [
      'Invalid Input Error: Cannot execute statement of type "EXECUTE" on database "x" which is attached in read-only mode!',
      'DUCKDB_READ_ONLY'
    ],
    [
      'TransactionContext Error: Cannot write to database "x" - transaction is launched in read-only mode',
      'DUCKDB_TRANSACTION_CONTEXT'
    ],
    [
      'Binder Error: Failed to export database: table ""employees"" has a self-referencing foreign key constraint which is currently not supported for exporting',
      'DUCKDB_EXPORT_SELF_FK'
    ]
  ])('%s', (message, code) => {
    expect(classifyDuckdbMessage(message)).toBe(code);
  });

  it('gives no code to a message without a category', () => {
    expect(classifyDuckdbMessage('something odd happened')).toBeUndefined();
  });
});

describe('toDuckdbError', () => {
  it('carries the code, keeps DuckDB wording and explains the actionable cases', () => {
    const locked = toDuckdbError(
      new Error(
        'IO Error: Could not set lock on file "/x": Conflicting lock is held in node (PID 1)'
      )
    );
    expect(locked.code).toBe('DUCKDB_LOCKED');
    expect(locked.message).toMatch(/open in another application/);
    expect(locked.message).toMatch(/Conflicting lock is held/);

    const empty = toDuckdbError(
      new Error('IO Error: The file "/x" exists, but it is not a valid DuckDB database file!')
    );
    expect(empty.code).toBe('DUCKDB_NOT_A_DATABASE');
    expect(empty.message).toMatch(/empty file does not count/);

    const readOnly = toDuckdbError(
      new Error(
        'Invalid Input Error: Cannot execute statement of type "EXECUTE" on database "mydb" which is attached in read-only mode!'
      )
    );
    expect(readOnly.code).toBe('DUCKDB_READ_ONLY');
    expect(readOnly.message).toBe(
      'This connection is read-only, so it cannot change data. Open it read-write to edit.\n' +
        'Invalid Input Error: Cannot execute statement of type "EXECUTE" on database "mydb" which is attached in read-only mode!'
    );

    const selfFk = toDuckdbError(
      new Error(
        'Binder Error: Failed to export database: table ""employees"" has a self-referencing foreign key constraint which is currently not supported for exporting'
      )
    );
    expect(selfFk.code).toBe('DUCKDB_EXPORT_SELF_FK');
    expect(selfFk.message).toContain(
      "DuckDB cannot export a table that references itself with a foreign key (employees). Export the tables one by one with 'Export to file…', or drop that foreign key first."
    );
    expect(selfFk.message).toContain(
      'Binder Error: Failed to export database: table ""employees"" has a self-referencing foreign key constraint'
    );
  });

  it('keeps a syntax error as DuckDB wrote it, with the LINE marker', () => {
    const err = toDuckdbError(
      new Error('Parser Error: syntax error at or near "selec"\n\nLINE 1: selec 1\n        ^^^^^')
    );
    expect(err.code).toBe('DUCKDB_PARSER');
    expect(err.message).toContain('LINE 1: selec 1');
  });

  it('drops the driver wrapper from the message but keeps the original as the cause', () => {
    const original = new Error(
      'Failed to extract statements: Parser Error: syntax error at or near "at"\n\nLINE 1: x'
    );
    const err = toDuckdbError(original);
    expect(err.message.startsWith('Parser Error: syntax error')).toBe(true);
    expect(err.cause).toBe(original);
  });

  it('passes through an error that already has a code, and falls back to a generic one', () => {
    const own = duckdbError('DUCKDB_NOT_FOUND', 'no file');
    expect(toDuckdbError(own)).toBe(own);
    expect(toDuckdbError(new Error('mystery')).code).toBe('DUCKDB_ERROR');
    expect(toDuckdbError('a string').message).toBe('a string');
  });
});

describe('self-referencing foreign key export message', () => {
  it('names the table whether or not DuckDB quotes it', () => {
    for (const quoted of ['""nodes""', '"nodes"', 'nodes']) {
      const err = toDuckdbError(
        new Error(
          `Binder Error: Failed to export database: table ${quoted} has a self-referencing foreign key constraint which is currently not supported for exporting`
        )
      );
      expect(err.code).toBe('DUCKDB_EXPORT_SELF_FK');
      expect(err.message).toContain('foreign key (nodes).');
    }
  });
});
