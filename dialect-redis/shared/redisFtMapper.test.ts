import { describe, expect, it } from 'vitest';
import { ftAggregateRows, ftSearchRows } from './redisFtMapper';

const enc = (value: string) => new TextEncoder().encode(value);

describe('ftSearchRows', () => {
  it('reads a RESP2 reply: total, then each key and its fields', () => {
    const reply = [
      2,
      'doc:1',
      ['name', 'Ann', 'age', '30'],
      'doc:2',
      ['name', 'Bob', 'city', 'Oslo']
    ];
    expect(ftSearchRows(reply, ['FT.SEARCH', 'idx', '*'])).toEqual({
      columns: ['key', 'name', 'age', 'city'],
      rows: [
        { key: 'doc:1', name: 'Ann', age: '30' },
        { key: 'doc:2', name: 'Bob', city: 'Oslo' }
      ],
      total: '2'
    });
  });

  it('keeps a field named key apart from the name of the key', () => {
    const args = ['FT.SEARCH', 'idx', '*'];
    const expected = {
      columns: ['key', '@key'],
      rows: [{ key: 'doc:1', '@key': 'red' }],
      total: '1'
    };
    expect(ftSearchRows([1, 'doc:1', ['key', 'red']], args)).toEqual(expected);
    const resp3 = {
      total_results: 1,
      results: [{ id: 'doc:1', extra_attributes: { key: 'red' } }]
    };
    expect(ftSearchRows(resp3, args)).toEqual(expected);
  });

  it('follows NOCONTENT, WITHSCORES, WITHPAYLOADS and WITHSORTKEYS in the RESP2 layout', () => {
    expect(ftSearchRows([2, 'a', 'b'], ['FT.SEARCH', 'i', '*', 'nocontent'])).toEqual({
      columns: ['key'],
      rows: [{ key: 'a' }, { key: 'b' }],
      total: '2'
    });
    const reply = [1, 'a', '0.5', 'p', '$x', ['n', '1']];
    expect(
      ftSearchRows(reply, ['FT.SEARCH', 'i', '*', 'WITHSCORES', 'WITHPAYLOADS', 'WITHSORTKEYS'])
    ).toEqual({
      columns: ['key', 'score', 'payload', 'sortkey', 'n'],
      rows: [{ key: 'a', score: '0.5', payload: 'p', sortkey: '$x', n: '1' }],
      total: '1'
    });
  });

  it('reads a RESP3 map reply, with byte strings as keys', () => {
    const result = (id: string, attrs: [string, string][], score?: number) =>
      new Map<unknown, unknown>([
        [enc('id'), enc(id)],
        ...(score !== undefined ? [[enc('score'), score] as [unknown, unknown]] : []),
        [enc('extra_attributes'), new Map(attrs.map(([k, v]) => [enc(k), enc(v)]))],
        [enc('values'), []]
      ]);
    const reply = new Map<unknown, unknown>([
      [enc('attributes'), []],
      [enc('format'), enc('STRING')],
      [
        enc('results'),
        [result('doc:1', [['name', 'Ann']], 1.5), result('doc:2', [['age', '40']], 0.5)]
      ],
      [enc('total_results'), 2],
      [enc('warning'), []]
    ]);
    const rows = ftSearchRows(reply, ['FT.SEARCH', 'i', '*', 'WITHSCORES']);
    expect(rows.columns).toEqual(['key', 'score', 'name', 'age']);
    expect(rows.total).toBe('2');
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows[1]!.score).toBe(0.5);
  });

  it('gives an empty page for an empty or odd reply', () => {
    expect(ftSearchRows([], ['FT.SEARCH'])).toEqual({ columns: ['key'], rows: [], total: null });
    expect(ftSearchRows([0], ['FT.SEARCH'])).toEqual({ columns: ['key'], rows: [], total: '0' });
  });
});

describe('ftAggregateRows', () => {
  it('reads RESP2 groups as rows with no key column', () => {
    const reply = [2, ['city', 'Oslo', 'n', '3'], ['city', 'Rome', 'n', '1']];
    expect(ftAggregateRows(reply, ['FT.AGGREGATE', 'i', '*'])).toEqual({
      columns: ['city', 'n'],
      rows: [
        { city: 'Oslo', n: '3' },
        { city: 'Rome', n: '1' }
      ],
      total: '2'
    });
  });

  it('splits off the cursor of WITHCURSOR', () => {
    const reply = [[1, ['n', '1']], 42];
    expect(ftAggregateRows(reply, ['FT.AGGREGATE', 'i', '*', 'WITHCURSOR'])).toEqual({
      columns: ['n'],
      rows: [{ n: '1' }],
      total: '1',
      cursor: '42'
    });
  });

  it('reads a RESP3 map reply', () => {
    const reply = new Map<unknown, unknown>([
      ['results', [new Map([['extra_attributes', new Map([['total', '70']])]])]],
      ['total_results', 1]
    ]);
    expect(ftAggregateRows(reply, ['FT.AGGREGATE', 'i', '*'])).toEqual({
      columns: ['total'],
      rows: [{ total: '70' }],
      total: '1'
    });
  });
});
