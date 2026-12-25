import { describe, expect, it } from 'vitest';
import type { DatabaseCheck } from '../collection.types';
import { databaseFinding, type QueryRows } from './databaseFinding';

const check = (more: Partial<DatabaseCheck> = {}): DatabaseCheck => ({
  id: 'c',
  kind: 'database',
  connectionId: 'db',
  query: { text: 'SELECT 1' },
  measure: 'first-value',
  operator: 'equals',
  expected: '',
  ...more
});
const found = (rows: unknown[][], more: Partial<QueryRows> = {}): QueryRows => ({
  columns: ['a', 'b'],
  types: ['text', 'text'],
  rows,
  isCut: false,
  ...more
});

describe('the number of rows', () => {
  const count = (operator: DatabaseCheck['operator'], expected: string, isCut = false) =>
    databaseFinding(
      check({ measure: 'row-count', operator }),
      found([['x'], ['y']], { isCut }),
      expected
    );

  it('is compared as a number', () => {
    expect(count('equals', '2.0')).toEqual({ isPassed: true, actual: '2' });
    expect(count('greater', '2')).toEqual({ isPassed: false, actual: '2' });
    expect(count('less', 'three')).toMatchObject({
      isPassed: false,
      problem: expect.stringMatching(/not a number/)
    });
  });

  it('says when it does not know', () => {
    expect(count('greater', '2', true)).toEqual({ isPassed: true, actual: 'more than 2' });
    expect(count('less', '2', true)).toMatchObject({ isPassed: false, actual: 'more than 2' });
    expect(count('equals', '2', true).isPassed).toBe(false);
    expect(count('not-equals', '2', true).isPassed).toBe(true);
    expect(count('equals', '5', true).problem).toMatch(/Count them in the query/);
  });
});

describe('the first value', () => {
  const first = (
    value: unknown,
    operator: DatabaseCheck['operator'],
    expected: string,
    type = ''
  ) => databaseFinding(check({ operator }), found([[value]], { types: [type] }), expected);

  it('is a text, and a number where the database says so', () => {
    expect(first('paid', 'equals', 'paid').isPassed).toBe(true);
    expect(first('1.50', 'equals', '1.5', 'numeric').isPassed).toBe(true);
    expect(first('0070', 'equals', '70', 'varchar').isPassed).toBe(false);
    expect(first('12345678901234567', 'equals', '12345678901234568', 'int8').isPassed).toBe(false);
    expect(first(true, 'equals', 'true').isPassed).toBe(true);
    expect(first({ a: 1 }, 'contains', '"a":1').isPassed).toBe(true);
    expect(first('10', 'greater', '9').isPassed).toBe(true);
    expect(first('ten', 'greater', '9').problem).toMatch(/not a number/);
  });

  it('is never like NULL', () => {
    expect(first(null, 'equals', 'paid')).toEqual({ isPassed: false, actual: 'NULL' });
    expect(first(null, 'equals', 'null').problem).toContain('IS NULL');
    expect(first(null, 'not-equals', 'NULL')).toMatchObject({ isPassed: false });
    expect(first(null, 'not-equals', 'paid').isPassed).toBe(true);
    expect(first(null, 'less', '5').isPassed).toBe(false);
  });

  it('is missing, bytes, or lost behind another of its name', () => {
    expect(databaseFinding(check(), found([]), '').problem).toMatch(/no row/);
    expect(first(new Uint8Array(2), 'equals', '').problem).toMatch(/not text/);
    const twice = found([['x', 'x']], { columns: ['id', 'id'] });
    expect(databaseFinding(check(), twice, 'x').problem).toMatch(/Two columns are called "id"/);
    const both = found([['x', 'y', 'y', 'x']], { columns: ['id', 'name', 'name', 'id'] });
    expect(databaseFinding(check(), both, 'x').problem).toMatch(/Two columns are called "id"/);
  });

  it('can be a zero date or hold large numbers', () => {
    expect(first(new Date(NaN), 'equals', '').problem).toMatch(/not text/);
    expect(first([1n, 2n], 'equals', '["1","2"]')).toMatchObject({ isPassed: true });
  });
});
