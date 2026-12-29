import { describe, expect, it } from 'vitest';
import {
  findMysqlRoutineHeader,
  maskMysqlComments,
  maskMysqlNonCode,
  readQualifiedMysqlIdent
} from './mysqlIdent';

describe('maskMysqlNonCode', () => {
  it('keeps every offset and the quotes, and blanks what is no code', () => {
    const sql = "SELECT 'it''s \\' AS', `a``b AS`, \"say \\\" AS\" -- AS\n, 1 /* AS */ AS n # AS";
    const masked = maskMysqlNonCode(sql);
    expect(masked).toHaveLength(sql.length);
    expect(masked.match(/AS/g)).toHaveLength(1);
    expect(masked.indexOf('AS')).toBe(sql.indexOf('AS n'));
    expect(masked.indexOf('\n')).toBe(sql.indexOf('\n'));
  });

  it('takes two dashes without a space for a double minus, and an open text to the end', () => {
    expect(maskMysqlNonCode('5--2 AS x')).toBe('5--2 AS x');
    expect(maskMysqlNonCode("a 'open AS")).toBe("a '       ");
  });
});

it('maskMysqlComments keeps texts and names', () => {
  expect(maskMysqlComments("f /* x */ '-- y' `#z`")).toBe("f         '-- y' `#z`");
});

it('readQualifiedMysqlIdent reads every kind of quote', () => {
  expect(readQualifiedMysqlIdent(' `a``b` . "c""d" (', 0)).toMatchObject({
    schema: 'a`b',
    name: 'c"d'
  });
  expect(readQualifiedMysqlIdent('größe(', 0)).toMatchObject({ name: 'größe', end: 5 });
});

describe('findMysqlRoutineHeader', () => {
  it('reads the name past comments and a definer, and tells the kinds apart', () => {
    const ddl =
      '-- CREATE FUNCTION no()\nCREATE DEFINER=`FUNCTION x`@`%` FUNCTION /* v2 */ shop.`my fn`() RETURN 1';
    expect(findMysqlRoutineHeader(ddl)).toMatchObject({
      schema: 'shop',
      name: 'my fn',
      hasDefiner: true
    });
    expect(findMysqlRoutineHeader(ddl, 'PROCEDURE')).toBeNull();
  });

  it.each([
    'CREATE FUNCTION IF NOT EXISTS f() RETURNS INT RETURN 1',
    'CREATE AGGREGATE FUNCTION f(x INT) RETURNS INT RETURN 1',
    "CREATE DEFINER='o\\'neil'@'localhost' FUNCTION f() RETURNS INT RETURN 1"
  ])('finds the name in %s', ddl => {
    expect(findMysqlRoutineHeader(ddl, 'FUNCTION')?.name).toBe('f');
  });
});
