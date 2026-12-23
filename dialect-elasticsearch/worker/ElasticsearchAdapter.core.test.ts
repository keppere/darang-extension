import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Client } from '@elastic/elasticsearch';
import { describe, it, expect, vi } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { ElasticsearchAdapter } from './ElasticsearchAdapter';
import { buildElasticsearchNode, enrichEsError } from './ElasticsearchAdapter.core';

/** The slice of the Elasticsearch client these tests drive; one assertion turns it into a `Client`. */
interface FakeSqlClient {
  sql: { query: (...args: never[]) => unknown; clearCursor?: (...args: never[]) => unknown };
}

function fakeEsClient(fake: FakeSqlClient): Client {
  return fake as Client;
}

const baseConfig = (over: Partial<ConnectionConfig> = {}): ConnectionConfig =>
  ({
    id: 'es-1',
    name: 'es-test',
    dialect: 'elasticsearch',
    host: 'localhost',
    port: 9200,
    ...over
  }) as ConnectionConfig;

describe('enrichEsError', () => {
  it('unwraps Elasticsearch error response object', () => {
    const err = {
      message: 'original message',
      body: {
        error: {
          type: 'index_not_found_exception',
          reason: 'no such index [my_index]',
          root_cause: [{ type: 'index_not_found_exception', reason: 'no such index [my_index]' }]
        },
        status: 404
      }
    };
    const enriched = enrichEsError(err) as { message: string };
    expect(enriched.message).toContain('[index_not_found_exception] no such index [my_index]');
    expect(enriched.message).toContain('(HTTP 404)');
  });

  it('leaves a bare non-object or already enriched error untouched', () => {
    expect(enrichEsError('boom')).toBe('boom');
    const enrichedOnce = enrichEsError({ message: 'plain' }) as { _enriched?: boolean };
    expect(enrichedOnce._enriched).toBe(true);
    expect(enrichEsError(enrichedOnce)).toBe(enrichedOnce);
  });
});

describe('buildElasticsearchNode', () => {
  it('applies the configured port when host is an https URL without port', () => {
    // When port is removed from Host (e.g. "https://203.0.113.10"),
    // it must use the configured port (e.g. 9200) instead of defaulting to 443
    const node = buildElasticsearchNode(
      baseConfig({
        host: 'https://203.0.113.10',
        port: 9200,
        ssl: true
      })
    );
    expect(node).toBe('https://203.0.113.10:9200');
  });

  it('falls back to default port 9200 when port is omitted in both host and config', () => {
    const node = buildElasticsearchNode({
      host: 'https://203.0.113.10',
      port: undefined,
      ssl: true
    });
    expect(node).toBe('https://203.0.113.10:9200');
  });

  it('applies the configured port when host is an http URL without port', () => {
    const node = buildElasticsearchNode(
      baseConfig({
        host: 'http://203.0.113.10',
        port: 9200,
        ssl: false
      })
    );
    expect(node).toBe('http://203.0.113.10:9200');
  });

  it('keeps port when host is an https URL with explicit port matching config', () => {
    const node = buildElasticsearchNode(
      baseConfig({
        host: 'https://203.0.113.10:9200',
        port: 9200,
        ssl: true
      })
    );
    expect(node).toBe('https://203.0.113.10:9200');
  });

  it('uses config.port if port was changed in config while host still has old port', () => {
    const node = buildElasticsearchNode(
      baseConfig({
        host: 'https://203.0.113.10:9200',
        port: 9201,
        ssl: true
      })
    );
    expect(node).toBe('https://203.0.113.10:9201');
  });

  it('constructs node from plain host, port, and ssl flag', () => {
    expect(
      buildElasticsearchNode(
        baseConfig({
          host: '203.0.113.10',
          port: 9200,
          ssl: false
        })
      )
    ).toBe('http://203.0.113.10:9200');

    expect(
      buildElasticsearchNode(
        baseConfig({
          host: '203.0.113.10',
          port: 9200,
          ssl: true
        })
      )
    ).toBe('https://203.0.113.10:9200');
  });

  it('does not duplicate port if plain host already had a port', () => {
    expect(
      buildElasticsearchNode(
        baseConfig({
          host: '203.0.113.10:9200',
          port: 9200,
          ssl: false
        })
      )
    ).toBe('http://203.0.113.10:9200');
  });

  it('preserves subpath prefix when present in host URL and strips trailing slashes', () => {
    expect(
      buildElasticsearchNode(
        baseConfig({
          host: 'https://es.example.com/cluster',
          port: 9200,
          ssl: true
        })
      )
    ).toBe('https://es.example.com:9200/cluster');

    expect(
      buildElasticsearchNode(
        baseConfig({
          host: 'https://es.example.com/cluster/',
          port: 9200,
          ssl: true
        })
      )
    ).toBe('https://es.example.com:9200/cluster');
  });

  it('aligns protocol with config.ssl when ssl is explicitly configured', () => {
    expect(
      buildElasticsearchNode(
        baseConfig({
          host: 'http://203.0.113.10',
          port: 9200,
          ssl: true
        })
      )
    ).toBe('https://203.0.113.10:9200');

    expect(
      buildElasticsearchNode(
        baseConfig({
          host: 'https://203.0.113.10',
          port: 9200,
          ssl: false
        })
      )
    ).toBe('http://203.0.113.10:9200');
  });

  it('handles IPv6 host addresses', () => {
    expect(
      buildElasticsearchNode(
        baseConfig({
          host: '::1',
          port: 9200,
          ssl: false
        })
      )
    ).toBe('http://[::1]:9200');

    expect(
      buildElasticsearchNode(
        baseConfig({
          host: '[::1]',
          port: 9200,
          ssl: false
        })
      )
    ).toBe('http://[::1]:9200');
  });
});

describe('ElasticsearchAdapter cancelQuery and terminate', () => {
  function createMockAdapter() {
    const adapter = new ElasticsearchAdapter();
    adapter.clusterName = 'test-cluster';
    return adapter;
  }

  it('cancels only the targeted query by queryId and rejects with ECANCEL', async () => {
    const adapter = createMockAdapter();

    let signal1: AbortSignal | undefined;
    let signal2: AbortSignal | undefined;

    let resolveQ2: (val: unknown) => void;
    const pClient2 = new Promise(resolve => {
      resolveQ2 = resolve;
    });

    adapter.client = fakeEsClient({
      sql: {
        query: vi.fn(async (params: { query: string }, options?: { signal?: AbortSignal }) => {
          if (params.query === 'SELECT 1') {
            signal1 = options?.signal;
            return new Promise((_, reject) => {
              options?.signal?.addEventListener('abort', () => {
                const err = new Error('Request aborted');
                err.name = 'RequestAbortedError';
                reject(err);
              });
            });
          }
          if (params.query === 'SELECT 2') {
            signal2 = options?.signal;
            return pClient2;
          }
        })
      }
    });

    const query1Promise = adapter.query(
      'SELECT 1',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      {
        queryId: 'q-1'
      }
    );

    const query2Promise = adapter.query(
      'SELECT 2',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      {
        queryId: 'q-2'
      }
    );

    await Promise.resolve();
    expect(adapter.activeQueries.has('q-1')).toBe(true);
    expect(adapter.activeQueries.has('q-2')).toBe(true);

    const cancelRes = await adapter.cancelQuery('q-1');
    expect(cancelRes).toBe(true);
    expect(signal1?.aborted).toBe(true);
    expect(signal2?.aborted).toBe(false);

    await expect(query1Promise).rejects.toMatchObject({
      code: 'ECANCEL'
    });

    resolveQ2!({ columns: [{ name: 'val', type: 'integer' }], rows: [[42]] });
    const res2 = await query2Promise;
    expect(res2.rows).toEqual([{ val: 42 }]);

    expect(adapter.activeQueries.has('q-1')).toBe(false);
    expect(adapter.activeQueries.has('q-2')).toBe(false);
  });

  it('resolves false for unknown or already finished queryIds', async () => {
    const adapter = createMockAdapter();
    adapter.client = fakeEsClient({
      sql: {
        query: vi.fn().mockResolvedValue({ columns: [{ name: 'n', type: 'integer' }], rows: [[1]] })
      }
    });

    expect(await adapter.cancelQuery('unknown-id')).toBe(false);

    await adapter.query('SELECT 1', [], undefined, undefined, undefined, 'sql', undefined, {
      queryId: 'finished-id'
    });

    expect(await adapter.cancelQuery('finished-id')).toBe(false);
  });

  it('swallows errors thrown during cancelQuery and resolves false', async () => {
    const adapter = createMockAdapter();
    const badController = new AbortController();
    badController.abort = () => {
      throw new Error('Explosion');
    };
    adapter.activeQueries.set('bad-id', badController);

    expect(await adapter.cancelQuery('bad-id')).toBe(false);
  });

  it('removes queryId and untracked entries on every exit path (success, error, cancel)', async () => {
    const adapter = createMockAdapter();

    // 1. Tracked success exit
    adapter.client = fakeEsClient({
      sql: {
        query: vi.fn().mockResolvedValue({ columns: [{ name: 'n', type: 'integer' }], rows: [[1]] })
      }
    });

    await adapter.query('SELECT 1', [], undefined, undefined, undefined, 'sql', undefined, {
      queryId: 'q-success'
    });
    expect(adapter.activeQueries.has('q-success')).toBe(false);
    expect(adapter.untrackedControllers.size).toBe(0);

    // 2. Untracked success exit
    await adapter.query('SELECT 1');
    expect(adapter.untrackedControllers.size).toBe(0);

    // 3. Tracked error exit
    adapter.client = fakeEsClient({
      sql: {
        query: vi.fn().mockRejectedValue(new Error('Syntax error'))
      }
    });

    await expect(
      adapter.query('SELECT invalid', [], undefined, undefined, undefined, 'sql', undefined, {
        queryId: 'q-error'
      })
    ).rejects.toThrow();
    expect(adapter.activeQueries.has('q-error')).toBe(false);

    // 4. Untracked error exit
    await expect(adapter.query('SELECT invalid')).rejects.toThrow();
    expect(adapter.untrackedControllers.size).toBe(0);

    // 5. Cancel exit
    adapter.client = fakeEsClient({
      sql: {
        query: vi.fn((_p: unknown, options?: { signal?: AbortSignal }) => {
          return new Promise((_, reject) => {
            options?.signal?.addEventListener('abort', () => {
              const e = new Error('Request aborted');
              e.name = 'RequestAbortedError';
              reject(e);
            });
          });
        })
      }
    });

    const cancelP = adapter.query(
      'SELECT 1',
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { queryId: 'q-cancel' }
    );
    await Promise.resolve();
    expect(adapter.activeQueries.has('q-cancel')).toBe(true);
    await adapter.cancelQuery('q-cancel');
    await expect(cancelP).rejects.toMatchObject({ code: 'ECANCEL' });
    expect(adapter.activeQueries.has('q-cancel')).toBe(false);
  });

  it('terminate() aborts all in-flight requests and the adapter keeps working afterwards', async () => {
    const adapter = createMockAdapter();

    let abortedCount = 0;
    adapter.client = fakeEsClient({
      sql: {
        query: vi.fn((_p: unknown, options?: { signal?: AbortSignal }) => {
          return new Promise((_, reject) => {
            options?.signal?.addEventListener('abort', () => {
              abortedCount++;
              const err = new Error('Request aborted');
              err.name = 'RequestAbortedError';
              reject(err);
            });
          });
        })
      }
    });

    const p1 = adapter.query('SELECT 1', [], undefined, undefined, undefined, 'sql', undefined, {
      queryId: 't-1'
    });
    const p2 = adapter.query('SELECT 2', [], undefined, undefined, undefined, 'sql', undefined, {
      queryId: 't-2'
    });
    const pUntracked = adapter.query('SELECT 3');

    await Promise.resolve();
    expect(adapter.activeQueries.size).toBe(2);
    expect(adapter.untrackedControllers.size).toBe(1);

    await adapter.terminate();

    await expect(p1).rejects.toMatchObject({ code: 'ECANCEL' });
    await expect(p2).rejects.toMatchObject({ code: 'ECANCEL' });
    await expect(pUntracked).rejects.toMatchObject({ code: 'ECANCEL' });
    expect(abortedCount).toBe(3);

    expect(adapter.activeQueries.size).toBe(0);
    expect(adapter.untrackedControllers.size).toBe(0);

    // Adapter keeps working afterwards:
    adapter.client = fakeEsClient({
      sql: {
        query: vi
          .fn()
          .mockResolvedValue({ columns: [{ name: 'ok', type: 'boolean' }], rows: [[true]] })
      }
    });

    const afterRes = await adapter.query('SELECT true');
    expect(afterRes.rows).toEqual([{ ok: true }]);
  });
});

describe('ElasticsearchAdapter getVersion and exact unsafe integer parsing', () => {
  async function withStubCluster(run: (port: number) => Promise<void>): Promise<void> {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.setHeader('x-elastic-product', 'Elasticsearch');
        const url = req.url ?? '/';
        if (url === '/' || url.startsWith('/?')) {
          res.end(
            JSON.stringify({
              name: 'node-1',
              cluster_name: 'stub-cluster',
              version: { number: '8.15.0', build_type: 'docker' }
            })
          );
          return;
        }
        if (url.startsWith('/_sql')) {
          res.end(
            '{"columns":[{"name":"safe","type":"long"},{"name":"big","type":"long"},{"name":"neg_big","type":"long"},{"name":"small","type":"integer"},{"name":"flt","type":"double"}],"rows":[[9007199254740991,9007199254740993,-9007199254740993,5,1.5]]}'
          );
          return;
        }
        if (url.startsWith('/_query')) {
          res.end('{"columns":[{"name":"big","type":"long"}],"values":[[9007199254740993]]}');
          return;
        }
        if (url.includes('/_search')) {
          res.end(
            '{"hits":{"hits":[{"_id":"1","_index":"t","_source":{"big":9007199254740993,"safe":9007199254740991,"flt":1.5}}]}}'
          );
          return;
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    try {
      await run(port);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }

  it('reports the server version from cluster info on getVersion()', async () => {
    await withStubCluster(async port => {
      const adapter = new ElasticsearchAdapter();
      await adapter.connect(baseConfig({ port }), '');
      try {
        expect(await adapter.getVersion()).toBe('8.15.0');
      } finally {
        await adapter.disconnect();
      }
    });
  });

  it('fetches getVersion() from client.info() when not cached during connect', async () => {
    const adapter = new ElasticsearchAdapter();
    adapter.client = {
      info: vi.fn().mockResolvedValue({ version: { number: '8.15.1' } })
    } as unknown as Client;

    expect(await adapter.getVersion()).toBe('8.15.1');
    expect(await adapter.getVersion()).toBe('8.15.1');
  });

  it('preserves integers outside ±(2^53 - 1) as exact digit strings in SQL, ES|QL and DSL', async () => {
    await withStubCluster(async port => {
      const adapter = new ElasticsearchAdapter();
      await adapter.connect(baseConfig({ port }), '');
      try {
        const sqlRes = await adapter.query('SELECT 1', [], undefined, undefined, undefined, 'sql');
        expect(sqlRes.rows).toEqual([
          {
            safe: 9007199254740991,
            big: '9007199254740993',
            neg_big: '-9007199254740993',
            small: 5,
            flt: 1.5
          }
        ]);

        const esqlRes = await adapter.query('FROM t', [], undefined, undefined, undefined, 'esql');
        expect(esqlRes.rows).toEqual([{ big: '9007199254740993' }]);

        const dslRes = await adapter.query(
          '{"query":{"match_all":{}}}',
          [],
          undefined,
          undefined,
          undefined,
          'dsl',
          't'
        );
        expect(dslRes.rows).toEqual([
          { _id: '1', _index: 't', big: '9007199254740993', safe: 9007199254740991, flt: 1.5 }
        ]);
      } finally {
        await adapter.disconnect();
      }
    });
  });
});
