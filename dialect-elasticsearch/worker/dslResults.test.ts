import { describe, expect, it } from 'vitest';
import { responseSets } from './dslResults';

const search = (total: unknown, more = {}) => ({
  hits: { total, hits: [{ _id: '1', _index: 'a', _score: null, _source: { _id: 'own', n: 1 } }] },
  ...more
});

describe('responseSets', () => {
  it('names the documents of a hit, whose own field of the same name stays apart', () => {
    expect(responseSets(search({ value: 1, relation: 'eq' }))).toEqual([
      {
        rows: [{ _id: '1', _index: 'a', '_source._id': 'own', n: 1 }],
        messages: [],
        isDocuments: true
      }
    ]);
  });

  it('says that there are more documents, and when their number is only a lower bound (ES-18)', () => {
    const messageOf = (total: unknown) => responseSets(search(total))[0].messages[0];
    expect(messageOf({ value: 1234, relation: 'eq' })).toContain('1 of 1,234 documents');
    expect(messageOf({ value: 10000, relation: 'gte' })).toContain('1 of at least 10,000');
    expect(messageOf(5)).toContain('1 of 5 documents');
  });

  it('leaves it to the caller to say that its own limit cut the documents off', () => {
    expect(responseSets(search(5), 0)[0].messages).toEqual([]);
  });

  it('says that a shard failed or the time ran out', () => {
    const [{ messages }] = responseSets(
      search(1, {
        timed_out: true,
        _shards: { total: 3, failed: 1, failures: [{ reason: { type: 'x', reason: 'bad' } }] }
      })
    );
    expect(messages).toEqual([
      expect.stringContaining('ran out of time'),
      expect.stringMatching(/1 of 3 shards failed.*\[x\] bad/)
    ]);
  });

  it('puts aggregations beside the hits, and alone when there are none (ES-17)', () => {
    const aggregations = { g: { buckets: [{ key: 'a', doc_count: 2 }] }, m: { value: 3 } };
    const rows = [
      { aggregation: 'g', key: 'a', doc_count: 2 },
      { aggregation: 'm', value: 3 }
    ];
    expect(responseSets(search(1, { aggregations }))[1]).toEqual({ rows, messages: [] });
    expect(responseSets({ hits: { total: 9, hits: [] }, aggregations })).toEqual([
      { rows, messages: [] }
    ]);
  });

  it('gives every answer of a multi search its own rows (ES-15)', () => {
    const sets = responseSets({
      responses: [search(1), { status: 404, error: { type: 'no', reason: 'gone' } }]
    });
    expect(sets.map(({ messages }) => messages[0])).toEqual([
      'Search 1 of 2.',
      'Search 2 of 2 failed: [no] gone'
    ]);
    expect(sets[1].rows).toMatchObject([{ status: 404 }]);
  });

  it.each([
    [{ items: [{ index: { status: 201 } }] }, [{ action: 'index', status: 201 }]],
    [
      [{ a: 1 }, 'x'],
      [{ a: 1 }, { value: 'x' }]
    ],
    [{ hits: { total: { value: 3 } } }, [{ hits: { total: { value: 3 } } }]],
    [{ responses: [] }, [{ responses: [] }]],
    ['text', [{ value: 'text' }]],
    [undefined, []]
  ])('shows %j as rows', (response, rows) => {
    expect(responseSets(response)).toEqual([{ rows, messages: [] }]);
  });
});
