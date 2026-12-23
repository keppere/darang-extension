import { describe, it, expect } from 'vitest';
import { isExecutableMysqlSql, mightHaveMultipleStatements, splitMysqlScript } from './mysqlScript';

describe('mightHaveMultipleStatements', () => {
  it('returns false when there is no semicolon or only a trailing semicolon', () => {
    expect(mightHaveMultipleStatements('SELECT 1')).toBe(false);
    expect(mightHaveMultipleStatements('SELECT 1;')).toBe(false);
    expect(mightHaveMultipleStatements('SELECT 1;   \n\t ')).toBe(false);
  });

  it('returns true for multiple statements, semicolons before trailing text, or DELIMITER', () => {
    expect(mightHaveMultipleStatements('SELECT 1; SELECT 2')).toBe(true);
    expect(mightHaveMultipleStatements("SELECT 'a;b'")).toBe(true);
    expect(mightHaveMultipleStatements('SELECT 1; -- note')).toBe(true);
    expect(mightHaveMultipleStatements('DELIMITER ;;\nSELECT 1;;')).toBe(true);
  });
});

describe('isExecutableMysqlSql', () => {
  it('rejects plain comments, whitespace, and stray punctuation', () => {
    expect(isExecutableMysqlSql('')).toBe(false);
    expect(isExecutableMysqlSql('   \n\t  ')).toBe(false);
    expect(isExecutableMysqlSql('-- trailing comment')).toBe(false);
    expect(isExecutableMysqlSql('# hash comment')).toBe(false);
    expect(isExecutableMysqlSql('/* block comment */')).toBe(false);
    expect(isExecutableMysqlSql(';')).toBe(false);
  });

  it('accepts regular statements and MySQL executable comments', () => {
    expect(isExecutableMysqlSql('SELECT 1')).toBe(true);
    expect(isExecutableMysqlSql('/*!40101 SET NAMES utf8mb4 */')).toBe(true);
  });
});

describe('splitMysqlScript', () => {
  it('keeps single statements as pass-through without rewriting', () => {
    expect(splitMysqlScript('SELECT 1')).toEqual({ kind: 'single' });
    expect(splitMysqlScript('SELECT 1;')).toEqual({ kind: 'single' });
    expect(splitMysqlScript("SELECT 'a;b';")).toEqual({ kind: 'single' });
    expect(splitMysqlScript('SELECT 1; -- trailing note')).toEqual({ kind: 'single' });
  });

  it('keeps single compound DDL with quoted definer containing spaces as single', () => {
    const sql =
      "CREATE DEFINER = 'user with spaces'@'localhost' PROCEDURE my_proc()\nBEGIN\n  SELECT 1;\nEND";
    expect(splitMysqlScript(sql)).toEqual({ kind: 'single' });
  });

  it('returns empty for comment-or-semicolon-only multi-chunk scripts', () => {
    expect(splitMysqlScript(';; -- only comments')).toEqual({ kind: 'empty' });
    expect(splitMysqlScript('DELIMITER ;;\nDELIMITER ;')).toEqual({ kind: 'empty' });
  });

  it('rewrites a single statement wrapped in DELIMITER directives', () => {
    expect(splitMysqlScript('DELIMITER ;;\nSELECT 1;;\nDELIMITER ;')).toEqual({
      kind: 'single-rewritten',
      sql: 'SELECT 1'
    });
  });

  it('splits multi-statement scripts and drops trailing comment fragments', () => {
    expect(
      splitMysqlScript(
        'CREATE TABLE ct(a INT); INSERT INTO ct VALUES (1), (2); SELECT a FROM ct ORDER BY a; -- done'
      )
    ).toEqual({
      kind: 'multi',
      statements: [
        'CREATE TABLE ct(a INT)',
        'INSERT INTO ct VALUES (1), (2)',
        'SELECT a FROM ct ORDER BY a'
      ],
      hasDelimiter: false
    });
  });

  it('splits DELIMITER scripts containing compound routines and trailing calls', () => {
    const sql = `DELIMITER ;;
CREATE PROCEDURE p()
BEGIN
  SELECT 1;
END;;
DELIMITER ;
CALL p();`;
    expect(splitMysqlScript(sql)).toEqual({
      kind: 'multi',
      statements: ['CREATE PROCEDURE p()\nBEGIN\n  SELECT 1;\nEND', 'CALL p()'],
      hasDelimiter: true
    });
  });
});
