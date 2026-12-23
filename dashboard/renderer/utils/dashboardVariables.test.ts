import { describe, it, expect } from 'vitest';
import { findReferencedVariableNames, widgetReferencesVariable } from './dashboardVariables';

describe('dashboardVariables utilities', () => {
  describe('findReferencedVariableNames', () => {
    it('should find variables referenced in the three forms: $name, ${name}, and ${name:format}', () => {
      const sql = 'SELECT $host, ${db}, ${env:sqlquote} FROM metrics WHERE status = $status';
      const names = ['host', 'db', 'env', 'status', 'unused'];
      expect(findReferencedVariableNames(sql, names)).toEqual(['host', 'db', 'env', 'status']);
    });

    it('should distinguish prefix names ($id vs $id2, $a vs $a_b)', () => {
      const sqlId2 = 'SELECT * FROM items WHERE id2 = $id2';
      expect(findReferencedVariableNames(sqlId2, ['id', 'id2'])).toEqual(['id2']);

      const sqlId = 'SELECT * FROM items WHERE id = $id';
      expect(findReferencedVariableNames(sqlId, ['id', 'id2'])).toEqual(['id']);

      const sqlAb = 'SELECT $a_b FROM t';
      expect(findReferencedVariableNames(sqlAb, ['a', 'a_b'])).toEqual(['a_b']);

      const sqlA = 'SELECT $a, $a_b FROM t';
      expect(findReferencedVariableNames(sqlA, ['a', 'a_b'])).toEqual(['a', 'a_b']);
    });

    it('should ignore $__ macros like $__from, $__to, and $__timeFrom()', () => {
      const sql = 'SELECT * FROM t WHERE time >= $__from AND time <= $__to AND host = $host';
      expect(findReferencedVariableNames(sql, ['from', 'to', '__from', '$__from', 'host'])).toEqual(
        ['host']
      );
    });

    it('should return repeated variable occurrences only once', () => {
      const sql = 'SELECT $id, ${id}, ${id:csv}, $id FROM users WHERE id = $id';
      expect(findReferencedVariableNames(sql, ['id'])).toEqual(['id']);
    });

    it('should handle empty names array, empty strings, and empty SQL', () => {
      expect(findReferencedVariableNames('', ['id'])).toEqual([]);
      expect(findReferencedVariableNames('SELECT 1', [])).toEqual([]);
      expect(findReferencedVariableNames('SELECT $id', ['', ' '])).toEqual([]);
      expect(findReferencedVariableNames('SELECT 1', [''])).toEqual([]);
    });

    it('should match regex-special variable names correctly', () => {
      const sql = 'SELECT * FROM t WHERE col = ${my.var:raw} AND col2 = $other_var';
      expect(findReferencedVariableNames(sql, ['my.var', 'other_var'])).toEqual([
        'my.var',
        'other_var'
      ]);

      const sqlBracket = 'SELECT * FROM t WHERE col = ${prefix[0]}';
      expect(findReferencedVariableNames(sqlBracket, ['prefix[0]'])).toEqual(['prefix[0]']);
    });

    it('should match occurrences inside string literals', () => {
      const sql = "SELECT * FROM users WHERE status = '$status' AND env = '${env}'";
      expect(findReferencedVariableNames(sql, ['status', 'env'])).toEqual(['status', 'env']);
    });

    it('should return results in the order of names provided', () => {
      const sql = 'SELECT $z, $y, $x FROM t';
      expect(findReferencedVariableNames(sql, ['x', 'y', 'z'])).toEqual(['x', 'y', 'z']);
      expect(findReferencedVariableNames(sql, ['z', 'x', 'y'])).toEqual(['z', 'x', 'y']);
    });
  });

  describe('widgetReferencesVariable', () => {
    it('should return true when widget.sql references the variable', () => {
      const widget = {
        sql: 'SELECT * FROM logs WHERE host = $host'
      };
      expect(widgetReferencesVariable(widget, 'host')).toBe(true);
      expect(widgetReferencesVariable(widget, 'env')).toBe(false);
    });

    it('should return true when any target in widget.targets references the variable', () => {
      const widget = {
        sql: 'SELECT 1',
        targets: [
          { sql: 'SELECT * FROM t1' },
          { sql: 'SELECT * FROM t2 WHERE cluster = ${cluster:sqlquote}' }
        ]
      };
      expect(widgetReferencesVariable(widget, 'cluster')).toBe(true);
      expect(widgetReferencesVariable(widget, 'env')).toBe(false);
    });

    it('should handle widgets with missing or empty targets safely', () => {
      const widgetWithoutTargets = { sql: 'SELECT 1' };
      expect(widgetReferencesVariable(widgetWithoutTargets, 'host')).toBe(false);

      const widgetWithEmptyTargets = { sql: 'SELECT 1', targets: [] };
      expect(widgetReferencesVariable(widgetWithEmptyTargets, 'host')).toBe(false);

      const widgetWithUndefinedTargetSql = {
        sql: 'SELECT 1',
        targets: [{ id: 'A' } as { sql?: string }]
      };
      expect(widgetReferencesVariable(widgetWithUndefinedTargetSql, 'host')).toBe(false);
    });

    it('should never match $__ macros', () => {
      const widget = {
        sql: 'SELECT * FROM t WHERE time >= $__from AND time <= $__to'
      };
      expect(widgetReferencesVariable(widget, '__from')).toBe(false);
      expect(widgetReferencesVariable(widget, '$__from')).toBe(false);
      expect(widgetReferencesVariable(widget, 'from')).toBe(false);
    });
  });
  describe('dollar signs inside identifiers', () => {
    it('does not treat v$session or $tag$ as a reference', () => {
      expect(findReferencedVariableNames('SELECT * FROM v$session', ['session'])).toEqual([]);
      expect(findReferencedVariableNames('AS $body$ x $body$', ['body'])).toEqual([]);
      expect(findReferencedVariableNames('WHERE a = $session', ['session'])).toEqual(['session']);
    });
  });
});
