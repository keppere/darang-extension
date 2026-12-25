import { describe, expect, it } from 'vitest';
import { filterJson } from './jsonPath';
import { MAX_TABLE_CELLS, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS, tableOf } from './replyTable';

function read(text: string, path?: string) {
  const table = tableOf(text, path);
  if (!table.ok) throw new Error(table.reason);
  return table;
}

describe('tableOf', () => {
  it('makes a row of each object, with the columns in the order their keys appear', () => {
    const table = read('[{"b":1,"a":"x"},{"c":null,"a":"y"}]');
    expect(table.columns).toEqual(['b', 'a', 'c']);
    expect(table.rows).toEqual([
      ['1', '"x"', undefined],
      [undefined, '"y"', 'null']
    ]);
  });

  it('keeps every digit, and nested values as JSON on one line', () => {
    const { rows } = read(
      '[{"id":12345678901234567890,"price":1.10,"tags":[\n  1.50,\n  "a  b\\" c"\n],"by":{ "n": 1 }}]'
    );
    expect(rows).toEqual([['12345678901234567890', '1.10', '[1.50,"a  b\\" c"]', '{"n":1}']]);
  });

  it('lists the lists: objects first, then the longest, those inside a list together', () => {
    const text = JSON.stringify({
      ids: [1, 2, 3, 4, 5, 6],
      orders: [{ lines: [{ sku: 'a' }, { sku: 'b' }] }, { lines: [{ sku: 'c' }] }],
      'odd key': []
    });
    const table = read(text);
    expect(table.lists).toEqual([
      { path: '$.orders[*].lines', count: 3, hasObjects: true },
      { path: '$.orders', count: 2, hasObjects: true },
      { path: '$.ids', count: 6, hasObjects: false },
      { path: "$['odd key']", count: 0, hasObjects: false }
    ]);
    expect(table.rows).toEqual([['"a"'], ['"b"'], ['"c"']]);
    expect(read(text, '$.orders').columns).toEqual(['lines']);
    expect(read(text, '$.gone').path).toBe('$.orders[*].lines');
  });

  it('has one column for values that are not objects', () => {
    expect(read('[1,"two",[3]]')).toMatchObject({
      columns: ['value'],
      rows: [['1'], ['"two"'], ['[3]']]
    });
  });

  it('takes one text per line as a list', () => {
    expect(read('{"a":1}\n{"a":2}')).toMatchObject({ path: '$', rows: [['1'], ['2']] });
  });

  it('gives paths that the filter understands', () => {
    const text = JSON.stringify({ "it's a \\ key": [{ a: 1 }] });
    expect(filterJson(text, `${read(text).path}[*].a`).count).toBe(1);
  });

  it('keeps a masked secret, also where a number was', () => {
    expect(read('[{"key":"••••","pin":••••}]').rows).toEqual([['"••••"', '••••']]);
  });

  it('takes the last value of a repeated key', () => {
    expect(read('[{"a":1,"a":2}]').rows).toEqual([['2']]);
  });

  it('refuses what has no rows', () => {
    expect(tableOf('{"a":1}')).toEqual({ ok: false, reason: 'no-list' });
    expect(tableOf('[{"a":1}')).toEqual({ ok: false, reason: 'not-json' });
  });

  it('shows no column that only the rows it left out have', () => {
    const keys = (prefix: string) =>
      JSON.stringify(
        Object.fromEntries(Array.from({ length: 250 }, (_, index) => [`${prefix}${index}`, 1]))
      );
    const { rows, columns, columnCount } = read(
      `[${[...Array<string>(4000).fill(keys('a')), keys('b')].join()}]`
    );
    expect([rows.length, columns.length, columnCount]).toEqual([4000, 250, 250]);
  });

  it('stops at its limits and says how much there is', () => {
    const many = read(`[${'{"a":1},'.repeat(MAX_TABLE_ROWS)}{"a":2}]`);
    expect([many.rows.length, many.rowCount]).toEqual([MAX_TABLE_ROWS, MAX_TABLE_ROWS + 1]);
    const wideRow = JSON.stringify(
      Object.fromEntries(Array.from({ length: MAX_TABLE_COLUMNS + 1 }, (_, i) => [`k${i}`, i]))
    );
    const wide = read(`[${wideRow}${',{}'.repeat(3000)}]`);
    expect([wide.columns.length, wide.columnCount]).toEqual([
      MAX_TABLE_COLUMNS,
      MAX_TABLE_COLUMNS + 1
    ]);
    expect([wide.rows.length, wide.rowCount]).toEqual([MAX_TABLE_CELLS / MAX_TABLE_COLUMNS, 3001]);
  });

  it('ends soon on a deeply nested text', () => {
    const depth = 200_000;
    expect(read('['.repeat(depth) + ']'.repeat(depth)).listCount).toBeLessThan(1000);
  });
});
