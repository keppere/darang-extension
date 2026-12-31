import { describe, expect, it } from 'vitest';
import { mapColumns } from './mapColumns';

const NONE = { xAxisColumn: '', yAxisColumns: [], labelColumn: '', valueColumn: '' };
const field = (name: string, type = '') => ({ name, type, nullable: true });
const fields = [field('day', 'text'), field('visits', 'number'), field('errors', 'BIGINT')];

describe('mapColumns', () => {
  it('charts the numbers over the first column', () => {
    expect(mapColumns(fields, NONE)).toEqual({
      xAxisColumn: 'day',
      labelColumn: 'day',
      yAxisColumns: ['visits', 'errors'],
      valueColumn: 'visits'
    });
  });

  it('keeps what was chosen and is still there', () => {
    const chosen = {
      xAxisColumn: 'visits',
      labelColumn: 'gone',
      yAxisColumns: ['errors'],
      valueColumn: 'errors'
    };
    expect(mapColumns(fields, chosen)).toEqual({ ...chosen, labelColumn: 'day' });
    expect(mapColumns([], chosen)).toBe(chosen);
  });

  it('takes a number as the value and what is none as the label, in any order (ES-40)', () => {
    const picks = (type: string) => mapColumns([field('c', type), field('g', 'keyword')], NONE);
    for (const type of ['long', 'unsigned_long', 'BIGINT', 'real']) {
      expect(picks(type)).toEqual({
        xAxisColumn: 'g',
        labelColumn: 'g',
        yAxisColumns: ['c'],
        valueColumn: 'c'
      });
    }
    expect(mapColumns([field('g', 'text'), field('c', 'long')], NONE)).toMatchObject({
      labelColumn: 'g',
      valueColumn: 'c'
    });
    expect(mapColumns([field('a', 'int'), field('b', 'int')], NONE)).toMatchObject({
      labelColumn: 'a',
      valueColumn: 'b'
    });
  });

  it('goes by the rows when the type says nothing, and not by a name that only looks like a number', () => {
    const rows = [
      { p: 'x', c: 1 },
      { p: 'y', c: null }
    ];
    expect(mapColumns([field('p', 'point'), field('c')], NONE, rows)).toMatchObject({
      labelColumn: 'p',
      valueColumn: 'c'
    });
  });

  it('takes the other columns when none is a number', () => {
    expect(mapColumns([field('a'), field('b')], NONE).yAxisColumns).toEqual(['b']);
    expect(mapColumns([field('a')], NONE).valueColumn).toBe('a');
  });

  it('charts the counts of a search by the text of their keys', () => {
    const buckets = [
      { aggregation: 'per_month', key_as_string: 'April 2026', key: 1775001600000, doc_count: 3 },
      { aggregation: 'per_month', key_as_string: 'May 2026', key: 1777593600000, doc_count: 15 }
    ];
    const columns = [
      field('aggregation', 'text'),
      field('key_as_string', 'text'),
      field('key', 'integer'),
      field('doc_count', 'integer')
    ];
    expect(mapColumns(columns, NONE, buckets)).toEqual({
      xAxisColumn: 'key_as_string',
      labelColumn: 'key_as_string',
      yAxisColumns: ['doc_count'],
      valueColumn: 'doc_count'
    });
    const chosen = { ...NONE, xAxisColumn: 'aggregation', valueColumn: 'key' };
    expect(mapColumns(columns, chosen, buckets)).toMatchObject({
      xAxisColumn: 'aggregation',
      valueColumn: 'key'
    });
  });

  it('keeps a name that is the same in every row when there is no other one', () => {
    const rows = [
      { shop: 'Leeds', cups: 1 },
      { shop: 'Leeds', cups: 2 }
    ];
    expect(mapColumns([field('shop', 'text'), field('cups', 'int')], NONE, rows).xAxisColumn).toBe(
      'shop'
    );
  });
});
