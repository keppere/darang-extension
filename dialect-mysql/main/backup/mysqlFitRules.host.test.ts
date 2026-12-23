import { describe, it, expect } from 'vitest';
import { fitWarnings, type ObjectDefinition, type ServerIdentity } from '@host/main/backup';
import { MYSQL_FIT_RULES } from './mysqlFitRules';

const id = (over: Partial<ServerIdentity>): ServerIdentity => ({
  flavor: 'mysql',
  version: '8.0.46',
  series: '8.0',
  pin: 'a',
  maxAllowedPacket: 0,
  ...over
});

const table = (name: string, ddl: string): ObjectDefinition => ({
  ref: { kind: 'table', name },
  ddl,
  signature: ddl
});

const T_0900 =
  'CREATE TABLE `t` (`a` varchar(10) COLLATE utf8mb4_0900_ai_ci) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci';

describe('fitWarnings (MySQL and MariaDB)', () => {
  it('says nothing for the same release', () => {
    expect(fitWarnings(MYSQL_FIT_RULES, id({}), id({}), [table('t', T_0900)])).toEqual([]);
  });

  it('finds a 0900 collation that a 5.7 destination or a MariaDB destination lacks', () => {
    const w57 = fitWarnings(MYSQL_FIT_RULES, id({}), id({ version: '5.7.44', series: '5.7' }), [
      table('t', T_0900),
      table('plain', 'CREATE TABLE `plain` (`a` int)')
    ]);
    expect(w57).toHaveLength(1);
    expect(w57[0]).toMatch(/utf8mb4_0900.*5\.7\.44.*t\./);
    expect(w57[0]).not.toMatch(/plain/);
    const maria = id({ flavor: 'mariadb', version: '10.11.2-MariaDB', series: '10.11' });
    expect(fitWarnings(MYSQL_FIT_RULES, id({}), maria, [table('t', T_0900)])).toHaveLength(1);
  });

  it('is silent when the destination is newer in every way the rules know', () => {
    const v84 = id({ version: '8.4.1', series: '8.4' });
    expect(fitWarnings(MYSQL_FIT_RULES, id({ series: '5.7' }), v84, [table('t', T_0900)])).toEqual(
      []
    );
  });

  it('compares releases as numbers: MariaDB 10.11 is newer than 10.4', () => {
    const uca = table('t', 'CREATE TABLE t (a varchar(1) COLLATE utf8mb4_uca1400_ai_ci)');
    const maria = (series: string) =>
      id({ flavor: 'mariadb', version: `${series}.1-MariaDB`, series });
    expect(fitWarnings(MYSQL_FIT_RULES, maria('11.8'), maria('10.11'), [uca])).toHaveLength(1);
    expect(fitWarnings(MYSQL_FIT_RULES, maria('11.8'), maria('11.5'), [uca])).toEqual([]);
  });

  it('names INVISIBLE columns only on a table, and counts objects', () => {
    const inv = (n: string) => table(n, 'CREATE TABLE x (a int, b int INVISIBLE)');
    const w = fitWarnings(MYSQL_FIT_RULES, id({}), id({ version: '5.7.1', series: '5.7' }), [
      inv('a'),
      inv('b'),
      {
        ref: { kind: 'view', name: 'v' },
        ddl: 'CREATE VIEW v AS SELECT 1 /* INVISIBLE */',
        signature: ''
      }
    ]);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/^2 objects use INVISIBLE columns/);
  });

  it('explains that INVISIBLE columns are copied as ordinary visible columns', () => {
    const inv = table(
      't_invis',
      'CREATE TABLE `t_invis` (`id` int, `inv` int /*!80023 INVISIBLE */)'
    );
    const w = fitWarnings(MYSQL_FIT_RULES, id({}), id({ version: '5.7.44', series: '5.7' }), [inv]);
    expect(w).toHaveLength(1);
    expect(w[0]).toBe(
      '1 object uses INVISIBLE columns (MySQL 8.0.23), which the destination (5.7.44) does not have: table t_invis. It is copied, but the column is an ordinary visible column there.'
    );
  });

  it('flags CHECK constraints when mirroring to MySQL before 8.0.16', () => {
    const chk = table(
      't_check',
      'CREATE TABLE `t_check` (`id` int, `x` int, CONSTRAINT `chk_x` CHECK ((`x` > 0)))'
    );
    const nonFiring = table(
      't_safe',
      "CREATE TABLE `t_safe` (`check_in` datetime, `note` varchar(100) DEFAULT 'check' COMMENT 'desc of item')"
    );
    const w57 = fitWarnings(MYSQL_FIT_RULES, id({}), id({ version: '5.7.44', series: '5.7' }), [
      chk,
      nonFiring
    ]);
    expect(w57).toHaveLength(1);
    expect(w57[0]).toBe(
      '1 object uses CHECK constraints (MySQL 8.0.16), which the destination (5.7.44) does not have: table t_check. It is copied, but the destination accepts the table and drops the constraint, so it is not enforced there.'
    );

    // MariaDB has had CHECK constraints since 10.2: not missing on MariaDB 10.11
    const maria = id({ flavor: 'mariadb', version: '10.11.2-MariaDB', series: '10.11' });
    expect(fitWarnings(MYSQL_FIT_RULES, id({}), maria, [chk])).toEqual([]);

    // Not missing on MySQL 8.0.46
    expect(
      fitWarnings(MYSQL_FIT_RULES, id({}), id({ version: '8.0.46', series: '8.0' }), [chk])
    ).toEqual([]);
  });

  it('flags descending key parts when mirroring to MySQL before 8.0', () => {
    const desc = table(
      't_desc',
      'CREATE TABLE `t_desc` (`id` int, `a` int, KEY `ix_desc` (`a` DESC))'
    );
    const nonFiring = table(
      't_safe',
      "CREATE TABLE `t_safe` (`a` int, KEY `ix_asc` (`a`), `note` varchar(50) COMMENT 'desc of item')"
    );
    const w57 = fitWarnings(MYSQL_FIT_RULES, id({}), id({ version: '5.7.44', series: '5.7' }), [
      desc,
      nonFiring
    ]);
    expect(w57).toHaveLength(1);
    expect(w57[0]).toBe(
      '1 object uses descending key parts (MySQL 8.0), which the destination (5.7.44) does not have: table t_desc. It is copied, but the destination builds the index in ascending order instead.'
    );

    // Not missing on MySQL 8.0
    expect(
      fitWarnings(MYSQL_FIT_RULES, id({}), id({ version: '8.0.46', series: '8.0' }), [desc])
    ).toEqual([]);

    // MariaDB 10.11 has descending index support (10.8+): not missing
    const maria1011 = id({ flavor: 'mariadb', version: '10.11.2-MariaDB', series: '10.11' });
    expect(fitWarnings(MYSQL_FIT_RULES, id({}), maria1011, [desc])).toEqual([]);

    // MariaDB 10.5 lacks descending index support (< 10.8): missing
    const maria105 = id({ flavor: 'mariadb', version: '10.5.2-MariaDB', series: '10.5' });
    expect(fitWarnings(MYSQL_FIT_RULES, id({}), maria105, [desc])).toHaveLength(1);
  });

  it('does not read CHECK or DESC out of a comment, a default or a column name', () => {
    const t57 = id({ version: '5.7.44', series: '5.7' });
    const quiet = [
      table(
        't_comment',
        "CREATE TABLE `t_comment` (`n` int COMMENT 'rule: CHECK (n > 0), sorted DESC', `s` varchar(20) DEFAULT 'CHECK (1)')"
      ),
      table('t_named', 'CREATE TABLE `t_named` (`desc` int, `check` int, KEY `ix` (`desc`))')
    ];
    expect(fitWarnings(MYSQL_FIT_RULES, id({}), t57, quiet)).toEqual([]);
    // What 8.x really prints still fires: a named check, a descending part after a prefix length
    const real = [
      table(
        't_chk',
        'CREATE TABLE `t_chk` (`x` int,\n  CONSTRAINT `t_chk_chk_1` CHECK ((`x` > 0)))'
      ),
      table('t_pre', 'CREATE TABLE `t_pre` (`a` varchar(40),\n  KEY `ix` (`a`(10) DESC))')
    ];
    expect(fitWarnings(MYSQL_FIT_RULES, id({}), t57, real)).toHaveLength(2);
  });

  it('uses tense-neutral outcome for features reported as failed (It is / They are reported)', () => {
    const t1 = table('t1', T_0900);
    const t2 = table('t2', T_0900);
    const target57 = id({ version: '5.7.44', series: '5.7' });

    const wSingle = fitWarnings(MYSQL_FIT_RULES, id({}), target57, [t1]);
    expect(wSingle[0]).toContain('It is reported as failed and left out; the rest is mirrored.');
    expect(wSingle[0]).not.toContain('will be reported');

    const wPlural = fitWarnings(MYSQL_FIT_RULES, id({}), target57, [t1, t2]);
    expect(wPlural[0]).toContain('They are reported as failed and left out; the rest is mirrored.');
    expect(wPlural[0]).not.toContain('will be reported');
  });
});
