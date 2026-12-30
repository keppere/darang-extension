import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { ElasticsearchAdapter } from './ElasticsearchAdapter';
import { elasticsearchAdapterQueryMixin } from './ElasticsearchAdapter.query';

describe('ElasticsearchAdapter — engine-enforced read-only execution (Phase 2b)', () => {
  let requestMock: Mock<(params: { path: string }, options?: unknown) => Promise<unknown>>;
  let searchMock: typeof requestMock;
  let adapter: ElasticsearchAdapter;

  beforeEach(() => {
    requestMock = vi.fn().mockResolvedValue({ acknowledged: true });
    searchMock = vi.fn().mockResolvedValue({
      hits: {
        total: { value: 1, relation: 'eq' },
        hits: [{ _index: 'orders', _id: '1', _source: { item: 'sample' } }]
      }
    });

    adapter = {
      clusterName: 'test-es',
      activeQueries: new Map(),
      untrackedControllers: new Set(),
      requireClient: () => ({
        transport: {
          request: (params: { path: string }, options: unknown) =>
            (/_search$/i.test(params.path) ? searchMock : requestMock)(params, options)
        }
      })
    } as unknown as ElasticsearchAdapter;
  });

  const runDsl = (text: string, targetIndex?: string) =>
    elasticsearchAdapterQueryMixin.query.call(
      adapter,
      text,
      [],
      undefined,
      undefined,
      undefined,
      'dsl',
      targetIndex,
      { readOnly: true }
    );

  describe('document write endpoints are refused even when the id looks like a read endpoint', () => {
    it.each([
      'POST /orders/_doc/_search\n{"x":1}',
      'POST /orders/_create/_count\n{"x":1}',
      'POST /orders/_doc/_explain\n{"x":1}',
      'POST /orders/_update/_msearch\n{"doc":{}}'
    ])('refuses %s', async text => {
      await expect(runDsl(text)).rejects.toThrow(/read-only mode/);
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();
    });
  });

  it('refuses a toolbar index that makes a write of a bare search', async () => {
    await expect(runDsl('{"query":{}}', 'orders/_doc')).rejects.toThrow(/read-only mode/);
    expect(searchMock).not.toHaveBeenCalled();
  });

  describe('allowed read endpoints pass and execute against the client', () => {
    it('allows bare JSON _search', async () => {
      const res = await runDsl('{"query": {"match_all": {}}}');
      expect(searchMock).toHaveBeenCalledTimes(1);
      expect(res.rows).toEqual([{ _id: '1', _index: 'orders', item: 'sample' }]);
    });

    it('allows GET and POST _search (bare and index-scoped)', async () => {
      await runDsl('GET /_search\n{}');
      expect(searchMock).toHaveBeenCalledTimes(1);

      await runDsl('POST /_search\n{}');
      expect(searchMock).toHaveBeenCalledTimes(2);

      await runDsl('GET /orders/_search\n{}');
      expect(searchMock).toHaveBeenCalledTimes(3);

      await runDsl('POST /orders/_search\n{}');
      expect(searchMock).toHaveBeenCalledTimes(4);
    });

    it('allows GET and POST _count', async () => {
      requestMock.mockResolvedValueOnce({ count: 42 });
      await runDsl('GET /_count');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', path: '/_count' }),
        expect.anything()
      );

      requestMock.mockResolvedValueOnce({ count: 42 });
      await runDsl('POST /orders/_count\n{"query": {"match_all": {}}}');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'POST', path: '/orders/_count' }),
        expect.anything()
      );
    });

    it('allows POST _msearch', async () => {
      requestMock.mockResolvedValueOnce({ responses: [] });
      await runDsl('POST /_msearch\n{}');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'POST', path: '/_msearch' }),
        expect.anything()
      );
    });

    it('allows GET and POST _mget', async () => {
      requestMock.mockResolvedValueOnce({ docs: [] });
      await runDsl('GET /orders/_mget\n{"ids": ["1"]}');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', path: '/orders/_mget' }),
        expect.anything()
      );

      requestMock.mockResolvedValueOnce({ docs: [] });
      await runDsl('POST /_mget\n{"docs": []}');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'POST', path: '/_mget' }),
        expect.anything()
      );
    });

    it('allows GET _mapping (bare and index-scoped)', async () => {
      requestMock.mockResolvedValueOnce({ orders: { mappings: {} } });
      await runDsl('GET /_mapping');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', path: '/_mapping' }),
        expect.anything()
      );

      requestMock.mockResolvedValueOnce({ orders: { mappings: {} } });
      await runDsl('GET /orders/_mapping');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', path: '/orders/_mapping' }),
        expect.anything()
      );

      requestMock.mockResolvedValueOnce({ orders: { mappings: {} } });
      await runDsl('GET /orders/_mapping/field/item');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', path: '/orders/_mapping/field/item' }),
        expect.anything()
      );
    });

    it('allows GET _settings', async () => {
      requestMock.mockResolvedValueOnce({ orders: { settings: {} } });
      await runDsl('GET /orders/_settings');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', path: '/orders/_settings' }),
        expect.anything()
      );
    });

    it('allows GET _cat/*', async () => {
      requestMock.mockResolvedValueOnce([{ index: 'orders', status: 'open' }]);
      await runDsl('GET /_cat/indices');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', path: '/_cat/indices' }),
        expect.anything()
      );

      requestMock.mockResolvedValueOnce([{ cluster: 'lab' }]);
      await runDsl('GET /_cat/health');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', path: '/_cat/health' }),
        expect.anything()
      );
    });

    it('allows GET _cluster/health', async () => {
      requestMock.mockResolvedValueOnce({ status: 'green' });
      await runDsl('GET /_cluster/health');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', path: '/_cluster/health' }),
        expect.anything()
      );

      requestMock.mockResolvedValueOnce({ status: 'green' });
      await runDsl('GET /_cluster/health/orders');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', path: '/_cluster/health/orders' }),
        expect.anything()
      );
    });

    it('allows GET and POST _field_caps', async () => {
      requestMock.mockResolvedValueOnce({ fields: {} });
      await runDsl('GET /orders/_field_caps?fields=item');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'GET',
          path: '/orders/_field_caps',
          querystring: 'fields=item'
        }),
        expect.anything()
      );

      requestMock.mockResolvedValueOnce({ fields: {} });
      await runDsl('POST /_field_caps\n{"fields": ["item"]}');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'POST', path: '/_field_caps' }),
        expect.anything()
      );
    });

    it('allows GET and POST _validate/query', async () => {
      requestMock.mockResolvedValueOnce({ valid: true });
      await runDsl('GET /orders/_validate/query?q=item:sample');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'GET',
          path: '/orders/_validate/query',
          querystring: 'q=item:sample'
        }),
        expect.anything()
      );

      requestMock.mockResolvedValueOnce({ valid: true });
      await runDsl('POST /_validate/query\n{"query": {"match_all": {}}}');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'POST', path: '/_validate/query' }),
        expect.anything()
      );
    });

    it('allows GET and POST _explain', async () => {
      requestMock.mockResolvedValueOnce({ matched: true });
      await runDsl('GET /orders/_explain/1\n{"query": {"match_all": {}}}');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', path: '/orders/_explain/1' }),
        expect.anything()
      );

      requestMock.mockResolvedValueOnce({ matched: true });
      await runDsl('POST /orders/_explain/1\n{"query": {"match_all": {}}}');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'POST', path: '/orders/_explain/1' }),
        expect.anything()
      );
    });

    it('allows GET and POST _analyze', async () => {
      requestMock.mockResolvedValueOnce({ tokens: [] });
      await runDsl('GET /_analyze\n{"text": "Quick brown fox"}');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', path: '/_analyze' }),
        expect.anything()
      );

      requestMock.mockResolvedValueOnce({ tokens: [] });
      await runDsl('POST /orders/_analyze\n{"text": "Quick brown fox"}');
      expect(requestMock).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'POST', path: '/orders/_analyze' }),
        expect.anything()
      );
    });
  });

  describe('refused endpoints throw BEFORE any client call', () => {
    const refusedEndpoints = [
      ['PUT /orders', 'index creation DDL'],
      ['DELETE /orders', 'index deletion DDL'],
      ['POST /_bulk\n{"index":{"_index":"orders"}}\n{"item":"val"}', 'bulk indexing'],
      ['POST /orders/_doc\n{"item":"val"}', 'document creation'],
      ['PUT /orders/_doc/1\n{"item":"val"}', 'document put'],
      ['POST /orders/_create/1\n{"item":"val"}', 'document create'],
      ['PUT /orders/_create/1\n{"item":"val"}', 'document create PUT'],
      ['POST /orders/_update/1\n{"doc":{"item":"val"}}', 'document update'],
      ['POST /orders/_update_by_query\n{"query":{"match_all":{}}}', 'update by query'],
      ['POST /orders/_delete_by_query\n{"query":{"match_all":{}}}', 'delete by query'],
      ['POST /_reindex\n{"source":{"index":"a"},"dest":{"index":"b"}}', 'reindex'],
      ['POST /orders/_close', 'index close'],
      ['POST /orders/_open', 'index open'],
      ['POST /_aliases\n{"actions":[]}', 'aliases mutation'],
      ['PUT /_ilm/policy/cleanup', 'ILM policy put'],
      ['POST /_ilm/policy/cleanup', 'ILM policy post'],
      ['PUT /_snapshot/repo/snap1', 'snapshot create'],
      ['POST /_snapshot/repo/snap1', 'snapshot post'],
      ['POST /orders/_mapping\n{"properties":{}}', 'mapping modification with POST'],
      ['PUT /orders/_mapping\n{"properties":{}}', 'mapping modification with PUT'],
      ['POST /orders/_settings\n{"index":{}}', 'settings modification with POST'],
      ['PUT /orders/_settings\n{"index":{}}', 'settings modification with PUT'],
      ['POST /_cat/indices', '_cat with POST'],
      ['POST /_cluster/health', '_cluster/health with POST'],
      ['DELETE /orders/_search', 'DELETE method on _search'],
      ['PUT /orders/_search', 'PUT method on _search']
    ];

    for (const [command, label] of refusedEndpoints) {
      it(`refuses ${label} (${command.split('\n')[0]}) before touching client`, async () => {
        await expect(runDsl(command)).rejects.toThrow(
          /Cannot execute mutating DSL operation in read-only mode/i
        );
        expect(requestMock).not.toHaveBeenCalled();
        expect(searchMock).not.toHaveBeenCalled();
      });
    }
  });

  describe('path normalisation and bypass prevention', () => {
    it('refuses path traversal (..) before touching client', async () => {
      await expect(runDsl('GET /_search/../_bulk')).rejects.toThrow(/path traversal/i);
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();

      await expect(runDsl('POST /orders/../_bulk')).rejects.toThrow(/path traversal/i);
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();

      await expect(runDsl('GET /..')).rejects.toThrow(/path traversal/i);
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();
    });

    it('refuses encoded slashes (%2f, %5c) before touching client', async () => {
      await expect(runDsl('GET /_search%2f..%2f_bulk')).rejects.toThrow(/encoded slash/i);
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();

      await expect(runDsl('GET /_search%2F..%2F_bulk')).rejects.toThrow(/encoded slash/i);
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();

      await expect(runDsl('GET /_search/..%5c_bulk')).rejects.toThrow(/backslash/i);
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();

      await expect(runDsl('GET /_search/..\\_bulk')).rejects.toThrow(/backslash/i);
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();
    });

    it('refuses query-string trick (/_search?pretty/../_bulk) before touching client', async () => {
      await expect(runDsl('GET /_search?pretty/../_bulk')).rejects.toThrow(
        /path traversal.*query string/i
      );
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();

      await expect(runDsl('POST /_search?pretty/../_bulk\n{}')).rejects.toThrow(
        /path traversal.*query string/i
      );
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();

      await expect(runDsl('GET /orders/_search?a=b%2f..%2f_bulk')).rejects.toThrow(
        /encoded slash|path traversal/i
      );
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();
    });

    it('normalises casing so upper/mixed-casing cannot bypass the block', async () => {
      await expect(runDsl('POST /_BULK')).rejects.toThrow(
        /Cannot execute mutating DSL operation in read-only mode/i
      );
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();

      await expect(runDsl('POST /orders/_DOC')).rejects.toThrow(
        /Cannot execute mutating DSL operation in read-only mode/i
      );
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();

      // But allowed endpoints with uppercase work
      await runDsl('POST /_SEARCH\n{}');
      expect(searchMock).toHaveBeenCalledTimes(1);
    });

    it('normalises leading and trailing slashes', async () => {
      await expect(runDsl('POST ///_bulk///')).rejects.toThrow(
        /Cannot execute mutating DSL operation in read-only mode/i
      );
      expect(requestMock).not.toHaveBeenCalled();
      expect(searchMock).not.toHaveBeenCalled();

      await runDsl('POST ///_search///\n{}');
      expect(searchMock).toHaveBeenCalledTimes(1);
    });
  });
});
