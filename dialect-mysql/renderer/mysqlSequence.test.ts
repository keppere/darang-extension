// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  buildMysqlSequenceAlter,
  buildMysqlSequenceCreate,
  mysqlSequenceAdvanceSql,
  mysqlSequenceDetailsSql,
  mysqlSequenceDropSql,
  mysqlSequenceRestartSql,
  mysqlSequenceSetNextSql
} from './mysqlSequence';

describe('mysqlSequence (MariaDB)', () => {
  it('builds SELECT * style details query with text casts for bigints', () => {
    const sql = mysqlSequenceDetailsSql('shop', 'seq_order_no');
    expect(sql).toContain('FROM `shop`.`seq_order_no`');
    expect(sql).toContain('CAST(start_value AS CHAR) AS start_value');
    expect(sql).toContain('CAST(minimum_value AS CHAR) AS min_value');
    expect(sql).toContain('CAST(maximum_value AS CHAR) AS max_value');
    expect(sql).toContain('CAST(increment AS CHAR) AS increment_by');
    expect(sql).toContain('cycle_option AS cycle');
    expect(sql).toContain('CAST(cache_size AS CHAR) AS cache_size');
    expect(sql).toContain('CAST(next_not_cached_value AS CHAR) AS last_value');
  });

  it('builds CREATE SEQUENCE with MariaDB clauses (NOCACHE / NOCYCLE)', () => {
    expect(
      buildMysqlSequenceCreate('shop', 'seq_order_no', {
        incrementBy: '2',
        minVal: '10',
        maxVal: '100',
        cacheSize: '0',
        cycle: false
      })
    ).toBe(
      'CREATE SEQUENCE `shop`.`seq_order_no` START WITH 10 MINVALUE 10 MAXVALUE 100 INCREMENT BY 2 NOCACHE NOCYCLE;'
    );

    expect(
      buildMysqlSequenceCreate('shop', 'seq_cyc', {
        incrementBy: '1',
        minVal: '',
        maxVal: '',
        cacheSize: '25',
        cycle: true
      })
    ).toBe(
      'CREATE SEQUENCE `shop`.`seq_cyc` START WITH 1 NO MINVALUE NO MAXVALUE INCREMENT BY 1 CACHE 25 CYCLE;'
    );
  });

  it('starts a sequence that counts down at its largest value', () => {
    const down = { incrementBy: '-1', minVal: '1', maxVal: '100', cacheSize: '0', cycle: false };
    expect(buildMysqlSequenceCreate('shop', 's', down)).toContain('START WITH 100 MINVALUE 1');
    expect(buildMysqlSequenceCreate('shop', 's', { ...down, maxVal: '' })).not.toContain('START');
  });

  it('builds ALTER SEQUENCE and RENAME TABLE statements only for changed fields', () => {
    const old = {
      schema: 'shop',
      name: 's1',
      incrementBy: '1',
      minVal: '1',
      maxVal: '100',
      cacheSize: '10',
      cycle: false
    };
    expect(buildMysqlSequenceAlter(old, { ...old })).toEqual([]);
    expect(
      buildMysqlSequenceAlter(old, {
        ...old,
        name: 's2',
        maxVal: '',
        cacheSize: '0',
        cycle: true
      })
    ).toEqual([
      'ALTER SEQUENCE `shop`.`s1` NO MAXVALUE NOCACHE CYCLE;',
      'RENAME TABLE `shop`.`s1` TO `shop`.`s2`;'
    ]);
  });

  it('builds advance, restart, setNext (validating integer text), and drop statements', () => {
    expect(mysqlSequenceAdvanceSql('shop', 's1')).toBe('SELECT NEXTVAL(`shop`.`s1`) AS val;');
    expect(mysqlSequenceRestartSql('shop', 's1')).toBe('ALTER SEQUENCE `shop`.`s1` RESTART;');
    expect(mysqlSequenceSetNextSql('shop', 's1', '9007199254740993')).toBe(
      'ALTER SEQUENCE `shop`.`s1` RESTART WITH 9007199254740993;'
    );
    expect(() => mysqlSequenceSetNextSql('shop', 's1', '1; DROP TABLE t')).toThrow(
      /valid whole number/
    );
    expect(mysqlSequenceDropSql('shop', 's1')).toBe('DROP SEQUENCE IF EXISTS `shop`.`s1`;');
  });
});
