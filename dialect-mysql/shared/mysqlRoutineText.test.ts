import { describe, expect, it } from 'vitest';
import { findMysqlRoutineHeader } from './mysqlIdent';
import { commentForMode } from './mysqlRoutineText';

const forMode = (ddl: string, sqlMode?: string) =>
  commentForMode(ddl, findMysqlRoutineHeader(ddl)!.nameEnd, sqlMode);
const PLAIN = 'STRICT_TRANS_TABLES,NO_BACKSLASH_ESCAPES';

describe('commentForMode', () => {
  it.each([
    ['PROCEDURE `p`(a INT)', "SELECT 'a\\'"],
    ["FUNCTION `f`(a ENUM('x','(')) RETURNS enum('a','b') CHARSET utf8mb4", "RETURN '\\'"]
  ])('writes the comment as the mode reads it, and only the comment: %s', (head, body) => {
    const ddl = (comment: string) =>
      `CREATE ${head}\n    NO SQL\n    COMMENT '${comment}'\n${body}`;
    expect(forMode(ddl("it''s C:\\\\dir\\\\"), PLAIN)).toBe(ddl("it''s C:\\dir\\"));
    expect(forMode(ddl("it''s C:\\\\dir\\\\"), 'ANSI_QUOTES')).toBe(ddl("it''s C:\\\\dir\\\\"));
  });

  it('leaves a COMMENT of the body alone', () => {
    const ddl = "CREATE PROCEDURE p() ALTER TABLE t COMMENT 'a\\\\b'";
    expect(forMode(ddl, PLAIN)).toBe(ddl);
  });
});
