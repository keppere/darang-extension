import { describe, it, expect } from 'vitest';
import { adaptMariaDbDdlForMysql, mysqlCandidatesFor } from './MariaDbToMysqlDdl';

const mysql8 = new Set([
  'utf8mb4_0900_ai_ci',
  'utf8mb4_0900_as_ci',
  'utf8mb4_0900_as_cs',
  'utf8mb4_0900_bin',
  'utf8mb4_unicode_ci',
  'utf8mb4_unicode_520_ci',
  'utf8mb4_general_ci',
  'utf8mb4_bin',
  'utf8mb3_general_ci',
  'utf8mb3_bin',
  'latin1_swedish_ci',
  'latin1_general_cs',
  'latin1_bin'
]);
const has = (c: string) => mysql8.has(c);
const swap = (c: string, available = has) =>
  adaptMariaDbDdlForMysql(`COLLATE ${c}`, available).ddl.replace('COLLATE ', '');

describe('adaptMariaDbDdlForMysql', () => {
  const mariadb11 = `CREATE TABLE \`t\` (
  \`id\` int(11) NOT NULL AUTO_INCREMENT,
  \`name\` varchar(80) CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_ai_ci DEFAULT NULL,
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;`;

  it('replaces the MariaDB 11 default collation, in a column and in the table options', () => {
    const { ddl, replaced } = adaptMariaDbDdlForMysql(mariadb11, has);
    expect(ddl).not.toContain('uca1400');
    expect(ddl).toContain('COLLATE utf8mb4_0900_ai_ci DEFAULT NULL');
    expect(ddl).toContain('COLLATE=utf8mb4_0900_ai_ci;');
    expect(replaced).toEqual([{ from: 'utf8mb4_uca1400_ai_ci', to: 'utf8mb4_0900_ai_ci' }]);
  });

  it('keeps case and accent sensitivity, and drops a language tailoring', () => {
    expect(swap('utf8mb4_uca1400_as_cs')).toBe('utf8mb4_0900_as_cs');
    expect(swap('utf8mb4_uca1400_as_ci')).toBe('utf8mb4_0900_as_ci');
    expect(swap('utf8mb4_uca1400_german2_ai_ci')).toBe('utf8mb4_0900_ai_ci');
    expect(swap('utf8mb4_uca1400_nopad_ai_ci')).toBe('utf8mb4_0900_ai_ci');
    expect(swap('utf8mb4_uca1400_nopad_bin')).toBe('utf8mb4_0900_bin');
    expect(swap('utf8mb3_uca1400_ai_ci')).toBe('utf8mb3_general_ci');
  });

  it('never turns a binary or case-sensitive collation into a case-insensitive one', () => {
    const noOne = () => false; // the target's collations could not be read
    expect(swap('utf8mb4_uca1400_bin', noOne)).toBe('utf8mb4_bin');
    expect(swap('utf8mb4_uca1400_as_cs', noOne)).toBe('utf8mb4_bin');
    expect(swap('utf8mb3_uca1400_as_cs', noOne)).toBe('utf8mb3_bin');
    // MySQL 5.7: no 0900 collations.
    const old = (c: string) => c === 'utf8mb4_bin' || c === 'utf8mb4_unicode_ci';
    expect(swap('utf8mb4_uca1400_as_cs', old)).toBe('utf8mb4_bin');
    expect(swap('utf8mb4_uca1400_ai_ci', old)).toBe('utf8mb4_unicode_ci');
  });

  it('falls back to a padded, case-insensitive collation for an accent-insensitive one', () => {
    const old = (c: string) => c === 'utf8mb4_unicode_ci' || c === 'utf8mb4_general_ci';
    expect(swap('utf8mb4_uca1400_ai_ci', old)).toBe('utf8mb4_unicode_ci');
  });

  it('replaces NOPAD collations by their padded twin, whatever the name or kind', () => {
    expect(swap('utf8mb4_general_nopad_ci')).toBe('utf8mb4_general_ci');
    expect(swap('utf8mb4_nopad_bin')).toBe('utf8mb4_bin');
    expect(swap('latin1_nopad_bin')).toBe('latin1_bin');
    expect(swap('utf8mb4_unicode_520_nopad_ci')).toBe('utf8mb4_unicode_520_ci');
    expect(swap('latin1_general_nopad_cs')).toBe('latin1_general_cs');
  });

  it('reads the collation name in any case and compares it to the target in lower case', () => {
    expect(swap('UTF8MB4_UCA1400_AS_CS')).toBe('utf8mb4_0900_as_cs');
    expect(swap('UTF8MB4_UCA1400_BIN')).toBe('utf8mb4_0900_bin');
    expect(swap('UTF8MB4_GENERAL_NOPAD_CI')).toBe('utf8mb4_general_ci');
  });

  it('leaves a DDL that only uses shared collations untouched', () => {
    const plain = 'CREATE TABLE t (a varchar(5) COLLATE utf8mb4_unicode_ci) COLLATE=utf8mb4_bin;';
    const { ddl, replaced } = adaptMariaDbDdlForMysql(plain, has);
    expect(ddl).toBe(plain);
    expect(replaced).toEqual([]);
  });

  it('only rewrites COLLATE clauses: names, defaults and comments that look like collations stay', () => {
    const ddl = [
      'CREATE TABLE `user_nopad_bin` (',
      '  `is_nopad_ci` int DEFAULT NULL,',
      '  `metric_uca1400_ai_ci` int DEFAULT NULL,',
      "  `c` varchar(40) COLLATE utf8mb4_uca1400_ai_ci DEFAULT 'utf8mb4_uca1400_ai_ci' COMMENT 'uses COLLATE utf8mb4_uca1400_ai_ci /* x */',",
      "  `d` varchar(20) DEFAULT 'it''s COLLATE utf8mb4_nopad_bin'",
      ') ENGINE=InnoDB;'
    ].join('\n');
    const { ddl: out, replaced } = adaptMariaDbDdlForMysql(ddl, has);
    expect(out).toContain('`user_nopad_bin`');
    expect(out).toContain('`is_nopad_ci`');
    expect(out).toContain('`metric_uca1400_ai_ci`');
    expect(out).toContain("COLLATE utf8mb4_0900_ai_ci DEFAULT 'utf8mb4_uca1400_ai_ci'");
    expect(out).toContain("COMMENT 'uses COLLATE utf8mb4_uca1400_ai_ci /* x */'");
    expect(out).toContain("DEFAULT 'it''s COLLATE utf8mb4_nopad_bin'");
    expect(replaced).toEqual([{ from: 'utf8mb4_uca1400_ai_ci', to: 'utf8mb4_0900_ai_ci' }]);
  });

  it('does not rewrite inside comments', () => {
    const out = adaptMariaDbDdlForMysql(
      '/* COLLATE utf8mb4_uca1400_ai_ci */ CREATE TABLE t (a int) -- COLLATE utf8mb4_nopad_bin\n;',
      has
    );
    expect(out.replaced).toEqual([]);
  });
});

describe('mysqlCandidatesFor', () => {
  it('has nothing to say about a collation both servers have', () => {
    expect(mysqlCandidatesFor('utf8mb4_unicode_ci')).toEqual([]);
    expect(mysqlCandidatesFor('utf8mb4_0900_ai_ci')).toEqual([]);
  });
});
