import type { Client } from '@elastic/elasticsearch';
import { describe, it, expect, vi } from 'vitest';
import { ElasticsearchAdapter } from './ElasticsearchAdapter';
import { elasticsearchAdapterQueryMixin } from './ElasticsearchAdapter.query';

type FakeMethod = (...args: never[]) => unknown;

/** The slice of the Elasticsearch client these tests drive; one assertion turns it into a `Client`. */
interface FakeEsClient {
  sql?: { query: FakeMethod; clearCursor?: FakeMethod };
  search?: FakeMethod;
  transport?: { request: FakeMethod };
}

function fakeEsClient(fake: FakeEsClient): Client {
  return fake as Client;
}

function fakeAdapter(request: ReturnType<typeof vi.fn>): ElasticsearchAdapter {
  return {
    clusterName: 'lab',
    activeQueries: new Map(),
    untrackedControllers: new Set(),
    requireClient: () => ({ transport: { request } })
  } as unknown as ElasticsearchAdapter;
}

const esqlResponse = { columns: [{ name: 'n', type: 'long' }], values: [[1]] };

describe('ES|QL query parameters', () => {
  it('posts the bound values as `params` next to the query', async () => {
    const request = vi.fn().mockResolvedValue({ body: esqlResponse, warnings: null });
    const result = await elasticsearchAdapterQueryMixin.query.call(
      fakeAdapter(request),
      'FROM logs | WHERE host == ? AND n > ?;',
      ['web-1', 5],
      undefined,
      undefined,
      undefined,
      'esql'
    );

    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toMatchObject({
      method: 'POST',
      path: '/_query?format=json',
      body: { query: 'FROM logs | WHERE host == ? AND n > ?', params: ['web-1', 5] }
    });
    expect(result.rows).toEqual([{ n: 1 }]);
  });

  it('sends no `params` key when the query binds nothing', async () => {
    const request = vi.fn().mockResolvedValue({ body: esqlResponse, warnings: null });
    await elasticsearchAdapterQueryMixin.query.call(
      fakeAdapter(request),
      'FROM remote:logs-* | LIMIT 5',
      [],
      undefined,
      undefined,
      undefined,
      'esql'
    );
    expect(request.mock.calls[0][0].body).toEqual({ query: 'FROM remote:logs-* | LIMIT 5' });
  });

  it('tolerates a null params array from a caller that skipped the default', async () => {
    const request = vi.fn().mockResolvedValue({ body: esqlResponse, warnings: null });
    await elasticsearchAdapterQueryMixin.query.call(
      fakeAdapter(request),
      'FROM logs',
      null as unknown as unknown[],
      undefined,
      undefined,
      undefined,
      'esql'
    );
    expect(request.mock.calls[0][0].body).toEqual({ query: 'FROM logs' });
  });
});

describe('SQL maxRows and cursor capping', () => {
  it('requests fetch_size = maxRows + 1 and closes cursor when surplus exists', async () => {
    const clearCursor = vi.fn().mockResolvedValue({ acknowledged: true });
    const queryMock = vi.fn().mockResolvedValue({
      columns: [{ name: 'id', type: 'integer' }],
      rows: [[1], [2], [3], [4]], // 4 rows returned for maxRows = 3
      cursor: 'test-cursor-1'
    });

    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({
      sql: {
        query: queryMock,
        clearCursor
      }
    });

    const onRowBatch = vi.fn();
    const result = await adapter.query(
      'SELECT id FROM test',
      [],
      undefined,
      onRowBatch,
      undefined,
      'sql',
      undefined,
      { maxRows: 3 }
    );

    // fetch_size is maxRows + 1
    expect(queryMock).toHaveBeenCalledTimes(1);
    expect(queryMock.mock.calls[0][0]).toMatchObject({
      query: 'SELECT id FROM test',
      format: 'json',
      fetch_size: 4
    });

    // Cursor is closed
    // The cursor is freed without the run's signal, so it also works after a cancel
    expect(clearCursor).toHaveBeenCalledWith({ cursor: 'test-cursor-1' });

    // When onRowBatch is provided, rows are streamed to onRowBatch and result.rows is []
    expect(result.rows).toEqual([]);
    expect(result.rowCount).toBe(3);
    expect(result.truncated).toBe(true);
    expect(onRowBatch).toHaveBeenCalledWith([{ id: 1 }, { id: 2 }, { id: 3 }]);

    // When onRowBatch is omitted, result.rows contains the capped rows
    const resNoBatch = await adapter.query(
      'SELECT id FROM test',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { maxRows: 3 }
    );
    expect(resNoBatch.rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(resNoBatch.rowCount).toBe(3);
    expect(resNoBatch.truncated).toBe(true);
  });

  it('pages on while the cursor continues, and marks truncated once a surplus row is seen', async () => {
    const clearCursor = vi.fn().mockResolvedValue({ acknowledged: true });
    const queryMock = vi
      .fn()
      .mockResolvedValueOnce({
        columns: [{ name: 'id', type: 'integer' }],
        rows: [[1], [2]], // fills the cap exactly; the cursor says more may follow
        cursor: 'cursor-more'
      })
      .mockResolvedValueOnce({
        columns: [{ name: 'id', type: 'integer' }],
        rows: [[3]], // the surplus row that proves the cut
        cursor: 'cursor-last'
      });

    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({ sql: { query: queryMock, clearCursor } });

    const result = await adapter.query(
      'SELECT id FROM test',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { maxRows: 2 }
    );

    expect(queryMock).toHaveBeenCalledTimes(2);
    expect(queryMock.mock.calls[1][0]).toEqual({ cursor: 'cursor-more', format: 'json' });
    expect(clearCursor).toHaveBeenCalledWith({ cursor: 'cursor-last' });
    expect(result.rows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(result.truncated).toBe(true);
  });

  it('a cap equal to the row count is not truncated even when the server ends with an empty page', async () => {
    const clearCursor = vi.fn().mockResolvedValue({ acknowledged: true });
    const queryMock = vi
      .fn()
      .mockResolvedValueOnce({
        columns: [{ name: 'id', type: 'integer' }],
        rows: [[1], [2]],
        cursor: 'cursor-more'
      })
      .mockResolvedValueOnce({ columns: [], rows: [] });

    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({ sql: { query: queryMock, clearCursor } });

    const result = await adapter.query(
      'SELECT id FROM test',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { maxRows: 2 }
    );

    expect(result.rows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(result.truncated).toBeUndefined();
  });

  it('never asks for a page larger than the Elasticsearch limit of 10,000', async () => {
    const queryMock = vi.fn().mockResolvedValue({
      columns: [{ name: 'id', type: 'integer' }],
      rows: []
    });
    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({ sql: { query: queryMock, clearCursor: vi.fn() } });

    await adapter.query(
      'SELECT id FROM test',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      {
        maxRows: 10_000
      }
    );

    expect(queryMock.mock.calls[0][0].fetch_size).toBe(10_000);
  });

  it('does not set truncated and does not clear cursor when no surplus exists', async () => {
    const clearCursor = vi.fn();
    const queryMock = vi.fn().mockResolvedValue({
      columns: [{ name: 'id', type: 'integer' }],
      rows: [[1], [2]]
      // no cursor
    });

    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({
      sql: {
        query: queryMock,
        clearCursor
      }
    });

    const result = await adapter.query(
      'SELECT id FROM test',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { maxRows: 3 }
    );

    expect(queryMock.mock.calls[0][0].fetch_size).toBe(4);
    expect(clearCursor).not.toHaveBeenCalled();
    expect(result.rows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(result.rowCount).toBe(2);
    expect(result.truncated).toBeUndefined();
  });

  it('iterates cursor normally without fetch_size when maxRows is absent', async () => {
    const clearCursor = vi.fn().mockResolvedValue({ acknowledged: true });
    const queryMock = vi
      .fn()
      .mockResolvedValueOnce({
        columns: [{ name: 'id', type: 'integer' }],
        rows: [[1], [2]],
        cursor: 'cur-page-2'
      })
      .mockResolvedValueOnce({
        columns: [{ name: 'id', type: 'integer' }],
        rows: [[3], [4]],
        cursor: undefined
      });

    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({
      sql: {
        query: queryMock,
        clearCursor
      }
    });

    const result = await adapter.query('SELECT id FROM test');

    expect(queryMock).toHaveBeenCalledTimes(2);
    expect(queryMock.mock.calls[0][0].fetch_size).toBeUndefined();
    expect(result.rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
    expect(result.rowCount).toBe(4);
    expect(result.truncated).toBeUndefined();
  });

  it('handles maxRows = 0 by requesting fetch_size = 1 and delivering 0 rows', async () => {
    const clearCursor = vi.fn().mockResolvedValue({ acknowledged: true });
    const queryMock = vi.fn().mockResolvedValue({
      columns: [{ name: 'id', type: 'integer' }],
      rows: [[1]],
      cursor: 'c0'
    });

    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({
      sql: {
        query: queryMock,
        clearCursor
      }
    });

    const result = await adapter.query(
      'SELECT id FROM test',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { maxRows: 0 }
    );

    expect(queryMock.mock.calls[0][0].fetch_size).toBe(1);
    expect(result.rows).toEqual([]);
    expect(result.rowCount).toBe(0);
    expect(result.truncated).toBe(true);
  });
});

function sentSize(request: ReturnType<typeof vi.fn>): string | null {
  return new URLSearchParams(request.mock.calls[0][0].querystring).get('size');
}

describe('DSL maxRows capping', () => {
  it('caps search size to maxRows + 1, slices rows, and marks truncated when surplus exists', async () => {
    const searchMock = vi.fn().mockResolvedValue({
      hits: {
        hits: [
          { _id: '1', _index: 'idx', _source: { name: 'a' } },
          { _id: '2', _index: 'idx', _source: { name: 'b' } },
          { _id: '3', _index: 'idx', _source: { name: 'c' } }
        ]
      }
    });

    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({
      transport: { request: searchMock }
    });

    const onRowBatch = vi.fn();
    const result = await adapter.query(
      JSON.stringify({ query: { match_all: {} } }),
      [],
      undefined,
      onRowBatch,
      undefined,
      'dsl',
      'idx',
      { maxRows: 2 }
    );

    expect(searchMock).toHaveBeenCalledTimes(1);
    expect(sentSize(searchMock)).toBe('3'); // maxRows + 1
    expect(result.rows).toEqual([]);
    expect(result.rowCount).toBe(2);
    expect(result.truncated).toBe(true);
    expect(onRowBatch).toHaveBeenCalledWith(
      [
        { _id: '1', _index: 'idx', name: 'a' },
        { _id: '2', _index: 'idx', name: 'b' }
      ],
      0
    );

    // When onRowBatch is omitted, result.rows contains the capped rows
    const resNoBatch = await adapter.query(
      JSON.stringify({ query: { match_all: {} } }),
      [],
      undefined,
      undefined,
      undefined,
      'dsl',
      'idx',
      { maxRows: 2 }
    );
    expect(resNoBatch.rows).toEqual([
      { _id: '1', _index: 'idx', name: 'a' },
      { _id: '2', _index: 'idx', name: 'b' }
    ]);
    expect(resNoBatch.rowCount).toBe(2);
    expect(resNoBatch.truncated).toBe(true);
  });

  const runCapped = (answer: unknown, text: string, maxRows: number) => {
    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({ transport: { request: vi.fn().mockResolvedValue(answer) } });
    return adapter.query(text, [], undefined, undefined, undefined, 'dsl', 'idx', { maxRows });
  };
  const hit = (_id: string) => ({ _id, _index: 'idx', _source: {} });

  it('does not say that groups were cut because more documents match', async () => {
    const answer = {
      hits: { total: { value: 500, relation: 'eq' }, hits: [] },
      aggregations: { g: { buckets: [{ key: 'a', doc_count: 500 }] } }
    };
    const result = await runCapped(answer, '{"size":0,"aggs":{}}', 100);
    expect(result.rowCount).toBe(1);
    expect(result.truncated).toBeUndefined();
  });

  it('says of every result that was cut that it was', async () => {
    const answer = {
      responses: [{ hits: { hits: [hit('1')] } }, { hits: { hits: ['1', '2', '3'].map(hit) } }]
    };
    const result = await runCapped(answer, 'GET _msearch\n{}\n{}\n{}\n{}', 2);
    expect(result.truncated).toBeUndefined();
    expect(result.additionalResults?.[0]).toMatchObject({ rowCount: 2, truncated: true });
  });

  it('respects existing lower size in DSL query body', async () => {
    const searchMock = vi.fn().mockResolvedValue({
      hits: {
        hits: [{ _id: '1', _index: 'idx', _source: { val: 1 } }]
      }
    });

    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({
      transport: { request: searchMock }
    });

    const result = await adapter.query(
      JSON.stringify({ size: 1, query: { match_all: {} } }),
      [],
      undefined,
      undefined,
      undefined,
      'dsl',
      'idx',
      { maxRows: 5 }
    );

    expect(sentSize(searchMock)).toBe('1');
    expect(result.rows.length).toBe(1);
    expect(result.truncated).toBeUndefined();
  });
});

describe('ES|QL maxRows capping', () => {
  it('appends | LIMIT ${maxRows + 1} when query has no LIMIT clause and is safe', async () => {
    const request = vi.fn().mockResolvedValue({
      body: {
        columns: [{ name: 'h', type: 'keyword' }],
        values: [['host-1'], ['host-2'], ['host-3']]
      },
      warnings: null
    });

    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({
      transport: { request }
    });

    const onRowBatch = vi.fn();
    const result = await adapter.query(
      'FROM logs | WHERE status == 200',
      [],
      undefined,
      onRowBatch,
      undefined,
      'esql',
      undefined,
      { maxRows: 2 }
    );

    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0].body.query).toBe('FROM logs | WHERE status == 200\n| LIMIT 3');
    expect(result.rows).toEqual([]);
    expect(result.rowCount).toBe(2);
    expect(result.truncated).toBe(true);
    expect(result.sql).toBe('FROM logs | WHERE status == 200');
    expect(onRowBatch).toHaveBeenCalledWith([{ h: 'host-1' }, { h: 'host-2' }]);

    // When onRowBatch is omitted, result.rows contains the capped rows
    const resNoBatch = await adapter.query(
      'FROM logs | WHERE status == 200',
      [],
      undefined,
      undefined,
      undefined,
      'esql',
      undefined,
      { maxRows: 2 }
    );
    expect(resNoBatch.rows).toEqual([{ h: 'host-1' }, { h: 'host-2' }]);
    expect(resNoBatch.rowCount).toBe(2);
    expect(resNoBatch.truncated).toBe(true);
  });

  it('does not append LIMIT when query already contains a LIMIT clause', async () => {
    const request = vi.fn().mockResolvedValue({
      body: { columns: [{ name: 'n', type: 'long' }], values: [[1], [2], [3], [4], [5]] },
      warnings: null
    });

    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({
      transport: { request }
    });

    const result = await adapter.query(
      'FROM metrics | LIMIT 5',
      [],
      undefined,
      undefined,
      undefined,
      'esql',
      undefined,
      { maxRows: 3 }
    );

    expect(request.mock.calls[0][0].body.query).toBe('FROM metrics | LIMIT 5');
    // Cuts after response
    expect(result.rows).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(result.rowCount).toBe(3);
    expect(result.truncated).toBe(true);
  });

  it('appends LIMIT on a new line so a trailing line comment cannot swallow it', async () => {
    const request = vi.fn().mockResolvedValue({
      body: { columns: [{ name: 'x', type: 'integer' }], values: [[10]] },
      warnings: null
    });

    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'lab';
    adapter.client = fakeEsClient({
      transport: { request }
    });

    const result = await adapter.query(
      'FROM test // inline comment',
      [],
      undefined,
      undefined,
      undefined,
      'esql',
      undefined,
      { maxRows: 5 }
    );

    expect(request.mock.calls[0][0].body.query).toBe('FROM test // inline comment\n| LIMIT 6');
    expect(result.rows).toEqual([{ x: 10 }]);
    expect(result.truncated).toBeUndefined();
  });
});
