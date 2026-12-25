import { describe, expect, it } from 'vitest';
import { chartValue, kindsIn, rowsAsJson, shownValue, valueOf } from './tableValues';

const table = (columns: string[], ...rows: (string | undefined)[][]) => ({
  columns,
  rows,
  rowCount: rows.length,
  columnCount: columns.length
});

describe('values of a table', () => {
  it('charts numbers as numbers, and keeps the digits of an id', () => {
    expect(['7', '1.10', '1e2', '9007199254740993', '1e999', '"5"'].map(chartValue)).toEqual([
      7,
      1.1,
      100,
      '9007199254740993',
      '1e999',
      '5'
    ]);
    expect([chartValue(undefined), chartValue('null'), chartValue('true')]).toEqual([
      undefined,
      null,
      true
    ]);
  });

  it('reads each kind', () => {
    expect(valueOf(undefined)).toEqual({ kind: 'null' });
    expect(valueOf('null')).toEqual({ kind: 'null' });
    expect(valueOf('false')).toEqual({ kind: 'boolean', value: false });
    expect(valueOf('"a\\nb"')).toEqual({ kind: 'text', value: 'a\nb' });
    expect(valueOf('{"a":1}')).toEqual({ kind: 'json', value: '{"a":1}' });
    expect(valueOf('1.10')).toEqual({ kind: 'number', value: '1.10' });
    expect(valueOf('••••')).toEqual({ kind: 'text', value: '••••' });
  });

  it('shows a number as text when JavaScript would write it differently', () => {
    expect(['7', '1.10', '9007199254740993', '1e2'].map(shownValue)).toEqual([
      7,
      '1.10',
      '9007199254740993',
      '1e2'
    ]);
    expect([shownValue(undefined), shownValue('null')]).toEqual([undefined, null]);
  });

  it('names the kinds of a column without its nulls', () => {
    expect([...kindsIn([['1'], ['null'], [undefined], ['"a"']], 0)]).toEqual(['number', 'text']);
  });

  it('writes JSON with the values as they came, and leaves missing keys out', () => {
    const rows = table(
      ['id', 'by'],
      ['12345678901234567890', '{"n":1.10}'],
      [undefined, '••••'],
      ['null', '"a ••••"']
    );
    expect(rowsAsJson(rows, 'jsonl')).toBe(
      '{"id": 12345678901234567890, "by": {"n":1.10}}\n{"by": "••••"}\n{"id": null, "by": "a ••••"}\n'
    );
    expect(JSON.parse(rowsAsJson(rows, 'json'))).toHaveLength(3);
    expect(rowsAsJson(table(['a']), 'json')).toBe('[]\n');
    // The secret was a number inside of an object, and is in a text next to it.
    const nested = table(['a'], ['{"pin":••••,"list":[1,••••],"note":"is •••• \\" now"}']);
    expect(JSON.parse(rowsAsJson(nested, 'json'))).toEqual([
      { a: { pin: '••••', list: [1, '••••'], note: 'is •••• " now' } }
    ]);
  });
});
