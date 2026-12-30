import { describe, it, expect, beforeEach, vi } from 'vitest';
import { D1Adapter } from './D1Adapter';
import { cloudflareApiBase } from './D1Adapter.core';
import { withRawAnswers, type FetchMock } from './testing/rawAnswers';
import type { ConnectionConfig } from '@shared/types/connection.types';

function jsonResponse(body: unknown, init: { ok?: boolean; status?: number } = {}) {
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: async () => body
  } as Response;
}

const ACCOUNT_A = '0123456789abcdef0123456789abcdef';
const ACCOUNT_B = 'fedcba9876543210fedcba9876543210';
const DB_ID = '11111111-2222-3333-4444-555555555555';

const CONFIG: ConnectionConfig = {
  id: 'conn-1',
  name: 'Test D1',
  dialect: 'd1',
  host: '',
  port: 0,
  user: '',
  accountId: ACCOUNT_A,
  databaseId: DB_ID,
  apiToken: 'token-789'
};

describe('D1Adapter', () => {
  let adapter: D1Adapter;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    adapter = new D1Adapter();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', withRawAnswers(fetchMock as unknown as FetchMock));
  });

  it('keeps the condition, direction and expression of an index through an edit', async () => {
    const createIndex =
      'CREATE UNIQUE INDEX "live" ON "t" (lower(a), "b" DESC) WHERE "b" IS NOT NULL';
    const answers: Array<[RegExp, unknown[]]> = [
      [/index_list/, [{ name: 'live', unique: 1, origin: 'c', partial: 1 }]],
      [
        /index_xinfo/,
        [
          { name: null, desc: 0, key: 1 },
          { name: 'b', desc: 1, key: 1 }
        ]
      ],
      [/SELECT sql FROM sqlite_master/, [{ sql: createIndex }]]
    ];
    const save = vi.spyOn(adapter, 'executeAtomically').mockResolvedValue([]);
    vi.spyOn(adapter, 'execute').mockImplementation(async (_db, sql) => [
      {
        success: true,
        results: (answers.find(([statement]) => statement.test(sql))?.[1] ?? []) as Record<
          string,
          unknown
        >[]
      }
    ]);
    const [index] = await adapter.getIndexes('db', 't');
    await adapter.createTable('db', {
      name: 't',
      columns: [],
      indexes: [{ ...index, indexType: 'BTREE', isPrimary: false }]
    });
    expect(save.mock.calls[0][1]).toContainEqual({ sql: createIndex });
  });

  describe('connect', () => {
    it('requires an API token and nothing else', async () => {
      await expect(adapter.connect({ ...CONFIG, apiToken: undefined }, '')).rejects.toThrow(
        /require an API token/
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects an account or database id that is not an id, before any request', async () => {
      await expect(
        adapter.connect({ ...CONFIG, accountId: '../other?x=1', databaseId: undefined }, '')
      ).rejects.toThrow(/Account ID/);
      await expect(adapter.connect({ ...CONFIG, databaseId: 'a/b' }, '')).rejects.toThrow(
        /database ID/
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('pinned (a connection saved with a database id) sends one GET and lists that database', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ success: true, result: { name: 'my-db' }, errors: [], messages: [] })
      );

      await adapter.connect(CONFIG, '');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_A}/d1/database/${DB_ID}`,
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({ Authorization: 'Bearer token-789' })
        })
      );
      expect(await adapter.getDatabases()).toEqual(['my-db']);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('says that a token is wrong, not that it lacks a permission', async () => {
      const refused = (message: string) =>
        jsonResponse(
          { success: false, result: null, errors: [{ code: 9109, message }], messages: [] },
          { ok: false, status: 403 }
        );
      const tokenOnly = { ...CONFIG, accountId: undefined, databaseId: undefined };
      fetchMock.mockResolvedValueOnce(refused('Invalid access token'));
      await expect(adapter.connect(tokenOnly, '')).rejects.toThrow(/does not know this API token/);
      fetchMock.mockResolvedValueOnce(refused('Unauthorized to access requested resource'));
      await expect(adapter.connect(tokenOnly, '')).rejects.toThrow(/cannot list Cloudflare/);
    });

    it('surfaces Cloudflare API errors', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse(
          {
            success: false,
            result: null,
            errors: [{ code: 7003, message: 'Not found' }],
            messages: []
          },
          { ok: false, status: 404 }
        )
      );

      await expect(adapter.connect(CONFIG, '')).rejects.toThrow('Not found');
    });
  });

  describe('query', () => {
    beforeEach(async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ success: true, result: { name: 'my-db' }, errors: [], messages: [] })
      );
      await adapter.connect(CONFIG, '');
      fetchMock.mockClear();
    });

    it('maps a SELECT result into rows and fields', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          result: [
            {
              success: true,
              results: [
                { id: 1, name: 'Alice' },
                { id: 2, name: 'Bob' }
              ],
              meta: { duration: 0.1 }
            }
          ],
          errors: [],
          messages: []
        })
      );

      const result = await adapter.query('SELECT * FROM users');

      expect(result.rows).toEqual([
        { id: 1, name: 'Alice' },
        { id: 2, name: 'Bob' }
      ]);
      expect(result.fields.map(f => f.name)).toEqual(['id', 'name']);
      expect(result.fields.every(f => f.orgTable === 'users')).toBe(true);
    });

    it('maps a DML result into affectedRows/insertId', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          result: [{ success: true, results: [], meta: { changes: 1, last_row_id: 42 } }],
          errors: [],
          messages: []
        })
      );

      const result = await adapter.query("INSERT INTO users (name) VALUES ('Carl')");

      expect(result.rows).toEqual([]);
      expect(result.affectedRows).toBe(1);
      expect(result.insertId).toBe(42);
    });

    it('sends the bound params in the request body', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          result: [{ success: true, results: [{ id: 1 }], meta: {} }],
          errors: [],
          messages: []
        })
      );

      await adapter.query('SELECT * FROM users WHERE id = ?', [1]);

      const [, init] = fetchMock.mock.calls[0];
      expect(JSON.parse(init.body)).toEqual({
        sql: 'SELECT * FROM users WHERE id = 1'
      });
    });
  });

  describe('cancelQuery and maxRows', () => {
    beforeEach(async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ success: true, result: { name: 'my-db' }, errors: [], messages: [] })
      );
      await adapter.connect(CONFIG, '');
      fetchMock.mockClear();
    });

    it('says that a stopped write may have run', async () => {
      fetchMock.mockImplementationOnce(
        (_url: string, init: RequestInit) =>
          new Promise((_, reject) =>
            init.signal?.addEventListener('abort', () =>
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
            )
          )
      );
      const run = adapter.query(
        'INSERT INTO t VALUES (1)',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { queryId: 'w' }
      );
      await adapter.cancelQuery('w');
      await expect(run).rejects.toMatchObject({
        code: 'ESTOPUNCONFIRMED',
        message: expect.stringMatching(/D1 may have run it/)
      });
    });

    it('abort by id rejects with ECANCEL and touches only that request', async () => {
      let q1Signal: AbortSignal | undefined;
      let q2Signal: AbortSignal | undefined;
      let resolveQ2!: (res: Response) => void;

      fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string);
        if (body.sql.includes('users_1')) {
          q1Signal = init?.signal as AbortSignal;
          return new Promise<Response>((_, reject) => {
            q1Signal?.addEventListener('abort', () => {
              const err = new Error('The operation was aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        if (body.sql.includes('users_2')) {
          q2Signal = init?.signal as AbortSignal;
          return new Promise<Response>(resolve => {
            resolveQ2 = resolve;
          });
        }
        return Promise.reject(new Error(`Unexpected query: ${body.sql}`));
      });

      const p1 = adapter.query(
        'SELECT * FROM users_1',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { queryId: 'q-1' }
      );
      const p2 = adapter.query(
        'SELECT * FROM users_2',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { queryId: 'q-2' }
      );

      // Verify both are registered in activeQueries
      expect(adapter.activeQueries.has('q-1')).toBe(true);
      expect(adapter.activeQueries.has('q-2')).toBe(true);

      // Cancel only q-1
      const cancelled = await adapter.cancelQuery('q-1');
      expect(cancelled).toBe(true);
      expect(q1Signal?.aborted).toBe(true);
      expect(q2Signal?.aborted).toBe(false);

      // q-1 rejects with ECANCEL
      await expect(p1).rejects.toMatchObject({
        code: 'ECANCEL',
        message: 'Query was cancelled.'
      });

      // q-2 resolves successfully
      resolveQ2(
        jsonResponse({
          success: true,
          result: [{ success: true, results: [{ id: 2, name: 'Bob' }], meta: {} }],
          errors: [],
          messages: []
        })
      );
      const res2 = await p2;
      expect(res2.rows).toEqual([{ id: 2, name: 'Bob' }]);

      // Both query map entries are removed
      expect(adapter.activeQueries.has('q-1')).toBe(false);
      expect(adapter.activeQueries.has('q-2')).toBe(false);
      expect(adapter.activeQueries.size).toBe(0);
    });

    it('resolves false for unknown or already finished queryIds', async () => {
      // Unknown id
      expect(await adapter.cancelQuery('non-existent-id')).toBe(false);

      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          result: [{ success: true, results: [{ id: 1 }], meta: {} }],
          errors: [],
          messages: []
        })
      );

      await adapter.query(
        'SELECT * FROM users',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { queryId: 'q-finished' }
      );

      // Query already finished: activeQueries entry removed, cancelQuery returns false
      expect(await adapter.cancelQuery('q-finished')).toBe(false);
    });

    it('swallows errors from the cancel attempt itself and resolves false', async () => {
      fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      });

      const p = adapter.query(
        'SELECT * FROM users',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { queryId: 'q-throw' }
      );

      const controller = adapter.activeQueries.get('q-throw')!;
      expect(controller).toBeDefined();
      vi.spyOn(controller, 'abort').mockImplementationOnce(() => {
        throw new Error('Abort failed');
      });

      expect(await adapter.cancelQuery('q-throw')).toBe(false);

      // Clean up the running query
      controller.abort();
      await expect(p).rejects.toMatchObject({ code: 'ECANCEL' });
    });

    it('ensures activeQueries entry is gone after success, error, and cancel', async () => {
      // 1. Success path
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          result: [{ success: true, results: [{ id: 1 }], meta: {} }],
          errors: [],
          messages: []
        })
      );
      await adapter.query('SELECT 1', [], undefined, undefined, undefined, undefined, undefined, {
        queryId: 'q-success'
      });
      expect(adapter.activeQueries.has('q-success')).toBe(false);

      // 2. Error path (API error)
      fetchMock.mockResolvedValueOnce(
        jsonResponse(
          {
            success: false,
            result: null,
            errors: [{ code: 1000, message: 'D1 error' }],
            messages: []
          },
          { ok: false, status: 500 }
        )
      );
      await expect(
        adapter.query(
          'SELECT syntax_error',
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { queryId: 'q-error' }
        )
      ).rejects.toThrow('D1 error');
      expect(adapter.activeQueries.has('q-error')).toBe(false);

      // 3. Cancel path
      fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      });
      const pCancel = adapter.query(
        'SELECT * FROM slow_table',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { queryId: 'q-cancel' }
      );
      expect(adapter.activeQueries.has('q-cancel')).toBe(true);
      await adapter.cancelQuery('q-cancel');
      await expect(pCancel).rejects.toMatchObject({ code: 'ECANCEL' });
      expect(adapter.activeQueries.has('q-cancel')).toBe(false);
      expect(adapter.activeQueries.size).toBe(0);
    });

    it('multi-statement query supports cancelQuery and cleans up activeQueries', async () => {
      fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      });

      const p = adapter.query(
        'SELECT 1; SELECT 2;',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { queryId: 'q-multi' }
      );
      expect(adapter.activeQueries.has('q-multi')).toBe(true);

      const cancelled = await adapter.cancelQuery('q-multi');
      expect(cancelled).toBe(true);
      await expect(p).rejects.toMatchObject({ code: 'ECANCEL' });
      expect(adapter.activeQueries.has('q-multi')).toBe(false);
      expect(adapter.activeQueries.size).toBe(0);
    });

    it('maxRows cut + truncated limits delivered rows and onRowBatch', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          result: [
            {
              success: true,
              results: [
                { id: 1, name: 'Alice' },
                { id: 2, name: 'Bob' },
                { id: 3, name: 'Carol' },
                { id: 4, name: 'Dave' },
                { id: 5, name: 'Eve' }
              ],
              meta: { duration: 0.1 }
            }
          ],
          errors: [],
          messages: []
        })
      );

      const onRowBatch = vi.fn();
      const onFields = vi.fn();
      const result = await adapter.query(
        'SELECT * FROM users',
        [],
        undefined,
        onRowBatch,
        onFields,
        undefined,
        undefined,
        { maxRows: 2 }
      );

      expect(result.rows).toEqual([
        { id: 1, name: 'Alice' },
        { id: 2, name: 'Bob' }
      ]);
      expect(result.rowCount).toBe(2);
      expect(result.truncated).toBe(true);
      expect(onRowBatch).toHaveBeenCalledTimes(1);
      expect(onRowBatch).toHaveBeenCalledWith([
        { id: 1, name: 'Alice' },
        { id: 2, name: 'Bob' }
      ]);
      expect(onFields).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ name: 'id' }),
          expect.objectContaining({ name: 'name' })
        ])
      );
    });

    it('exact fit not truncated', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          result: [
            {
              success: true,
              results: [
                { id: 1, name: 'Alice' },
                { id: 2, name: 'Bob' }
              ],
              meta: { duration: 0.1 }
            }
          ],
          errors: [],
          messages: []
        })
      );

      const result = await adapter.query(
        'SELECT * FROM users',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { maxRows: 2 }
      );

      expect(result.rows).toHaveLength(2);
      expect(result.rowCount).toBe(2);
      expect(result.truncated).toBeUndefined();
    });

    it('fewer rows than maxRows is not truncated', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          result: [
            {
              success: true,
              results: [{ id: 1, name: 'Alice' }],
              meta: { duration: 0.1 }
            }
          ],
          errors: [],
          messages: []
        })
      );

      const result = await adapter.query(
        'SELECT * FROM users',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { maxRows: 5 }
      );

      expect(result.rows).toHaveLength(1);
      expect(result.truncated).toBeUndefined();
    });

    it('absent maxRows leaves existing behaviour unchanged and truncated undefined', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          result: [
            {
              success: true,
              results: [
                { id: 1, name: 'Alice' },
                { id: 2, name: 'Bob' },
                { id: 3, name: 'Carol' }
              ],
              meta: { duration: 0.1 }
            }
          ],
          errors: [],
          messages: []
        })
      );

      const result = await adapter.query('SELECT * FROM users');

      expect(result.rows).toHaveLength(3);
      expect(result.truncated).toBeUndefined();
    });

    it('maxRows: 0 cuts all rows and sets truncated: true if rows existed', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          result: [
            {
              success: true,
              results: [{ id: 1, name: 'Alice' }],
              meta: { duration: 0.1 }
            }
          ],
          errors: [],
          messages: []
        })
      );

      const onRowBatch = vi.fn();
      const result = await adapter.query(
        'SELECT * FROM users',
        [],
        undefined,
        onRowBatch,
        undefined,
        undefined,
        undefined,
        { maxRows: 0 }
      );

      expect(result.rows).toEqual([]);
      expect(result.rowCount).toBe(0);
      expect(result.truncated).toBe(true);
      expect(onRowBatch).toHaveBeenCalledWith([]);
      // Fields are still populated from the first raw row
      expect(result.fields.map(f => f.name)).toEqual(['id', 'name']);
    });
  });

  describe('terminate', () => {
    beforeEach(async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ success: true, result: { name: 'my-db' }, errors: [], messages: [] })
      );
      await adapter.connect(CONFIG, '');
      fetchMock.mockClear();
    });

    it('aborts all in-flight requests whether tracked by queryId or untracked', async () => {
      fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      });

      // Tracked query
      const p1 = adapter.query(
        'SELECT 1',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { queryId: 'q-term-1' }
      );
      // Untracked query
      const p2 = adapter.query('SELECT 2');

      expect(adapter.activeQueries.has('q-term-1')).toBe(true);

      // Call terminate()
      await adapter.terminate();

      await expect(p1).rejects.toMatchObject({ code: 'ECANCEL' });
      await expect(p2).rejects.toMatchObject({ code: 'ECANCEL' });

      expect(adapter.activeQueries.has('q-term-1')).toBe(false);
      expect(adapter.activeQueries.size).toBe(0);
    });
  });

  describe('transactions', () => {
    beforeEach(async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ success: true, result: { name: 'my-db' }, errors: [], messages: [] })
      );
      await adapter.connect(CONFIG, '');
      fetchMock.mockClear();
    });

    it('buffers writes and flushes them as one request on commit', async () => {
      await adapter.beginTransaction();
      const insertResult = await adapter.insertRow('my-db', 'users', { name: "O'Brien" });
      expect(insertResult).toEqual({ affectedRows: 1, insertId: undefined });
      expect(fetchMock).not.toHaveBeenCalled();

      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          result: [{ success: true, results: [], meta: {} }],
          errors: [],
          messages: []
        })
      );
      await adapter.commit();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(init.body);
      expect(body).toEqual({
        batch: [{ sql: 'INSERT INTO "users" ("name") VALUES (?)', params: ["O'Brien"] }]
      });
    });

    it('discards buffered writes on rollback without any network call', async () => {
      await adapter.beginTransaction();
      await adapter.insertRow('my-db', 'users', { name: 'Ghost' });
      await adapter.rollback();

      expect(fetchMock).not.toHaveBeenCalled();
      expect(adapter.inTransaction).toBe(false);
      expect(adapter.txBuffer).toEqual([]);
    });

    it('commit() is a no-op when nothing was buffered', async () => {
      await adapter.beginTransaction();
      await adapter.commit();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('one connection, many databases', () => {
    const U1 = '00000000-0000-0000-0000-000000000001';
    const U2 = '00000000-0000-0000-0000-000000000002';
    const U3 = '00000000-0000-0000-0000-000000000003';
    const TOKEN_ONLY: ConnectionConfig = {
      id: 'conn-2',
      name: 'Token only',
      dialect: 'd1',
      host: '',
      port: 0,
      user: '',
      apiToken: 'token-789'
    };

    type Route = unknown | ((url: string) => Response);
    /** Answers by URL path (query string ignored); an unlisted path is a Cloudflare 404. */
    function api(routes: Record<string, Route>) {
      fetchMock.mockImplementation(async (input: string) => {
        const path = new URL(input).pathname.replace(/^\/client\/v4/, '');
        if (!(path in routes)) {
          return jsonResponse(
            { success: false, result: null, errors: [{ code: 7003, message: `No route ${path}` }] },
            { ok: false, status: 404 }
          );
        }
        const route = routes[path];
        if (typeof route === 'function') return (route as (url: string) => Response)(input);
        return jsonResponse({ success: true, result: route, errors: [], messages: [] });
      });
    }
    const forbidden = () =>
      jsonResponse(
        { success: false, result: null, errors: [{ code: 9109, message: 'Forbidden' }] },
        { ok: false, status: 403 }
      );
    const queryOk = (rows: unknown[] = []) => [{ success: true, results: rows, meta: {} }];
    const calls = (suffix: string) =>
      fetchMock.mock.calls.filter(([url]) => new URL(url as string).pathname.endsWith(suffix));

    const A = `/accounts/${ACCOUNT_A}/d1/database`;
    const B = `/accounts/${ACCOUNT_B}/d1/database`;

    it('lists every database of the only account, under their plain names', async () => {
      api({
        '/accounts': [{ id: ACCOUNT_A, name: 'Acme' }],
        [A]: [
          { uuid: U1, name: 'orders' },
          { uuid: U2, name: 'billing' }
        ]
      });

      await adapter.connect(TOKEN_ONLY, '');

      expect(await adapter.getDatabases()).toEqual(['billing', 'orders']);
      expect(await adapter.getConnectionNote()).toBe('Found 2 databases.');
    });

    it('reads the database id from `id` when `uuid` is absent, and drops an item with neither', async () => {
      api({
        '/accounts': [{ id: ACCOUNT_A, name: 'Acme' }],
        [A]: [{ id: U1, name: 'orders' }, { name: 'ghost' }],
        [`${A}/${U1}/raw`]: queryOk([{ n: 1 }])
      });
      await adapter.connect(TOKEN_ONLY, '');

      expect(await adapter.getDatabases()).toEqual(['orders']);
      expect((await adapter.query('SELECT 1 AS n', [], 'orders')).rows).toEqual([{ n: 1 }]);
    });

    it('pages through accounts and databases', async () => {
      api({
        '/accounts': [{ id: ACCOUNT_A, name: 'Acme' }],
        [A]: (url: string) => {
          const page = Number(new URL(url).searchParams.get('page'));
          return jsonResponse({
            success: true,
            result: [{ uuid: page === 1 ? U1 : U2, name: page === 1 ? 'one' : 'two' }],
            result_info: { page, per_page: 100, total_pages: 2 },
            errors: [],
            messages: []
          });
        }
      });

      await adapter.connect(TOKEN_ONLY, '');

      expect(await adapter.getDatabases()).toEqual(['one', 'two']);
      expect(calls('/d1/database')).toHaveLength(2);
    });

    it('with several accounts, qualifies each database with its account, whatever order they arrive in', async () => {
      const routes = (accounts: unknown[]) => ({
        '/accounts': accounts,
        [A]: [{ uuid: U1, name: 'orders' }],
        [B]: [{ uuid: U2, name: 'orders' }]
      });
      api(
        routes([
          { id: ACCOUNT_A, name: 'Acme Prod' },
          { id: ACCOUNT_B, name: 'Acme Staging' }
        ])
      );
      await adapter.connect(TOKEN_ONLY, '');
      const first = await adapter.getDatabases();

      const other = new D1Adapter();
      api(
        routes([
          { id: ACCOUNT_B, name: 'Acme Staging' },
          { id: ACCOUNT_A, name: 'Acme Prod' }
        ])
      );
      await other.connect(TOKEN_ONLY, '');

      expect(first).toEqual(['orders (Acme Prod)', 'orders (Acme Staging)']);
      expect(await other.getDatabases()).toEqual(first);
      expect(await adapter.getConnectionNote()).toBe('Found 2 databases in 2 accounts.');
    });

    it('gives two accounts with the same name an id suffix each, and keeps "/" and "::" out of a name', async () => {
      api({
        '/accounts': [
          { id: ACCOUNT_A, name: 'Team' },
          { id: ACCOUNT_B, name: 'Team' }
        ],
        [A]: [{ uuid: U1, name: 'orders' }],
        [B]: [{ uuid: U2, name: 'orders' }]
      });
      await adapter.connect(TOKEN_ONLY, '');
      expect(await adapter.getDatabases()).toEqual([
        'orders (Team #012345)',
        'orders (Team #fedcba)'
      ]);

      const other = new D1Adapter();
      api({
        '/accounts': [
          { id: ACCOUNT_A, name: 'a/b::c' },
          { id: ACCOUNT_B, name: 'Other' }
        ],
        [A]: [{ uuid: U1, name: 'orders' }],
        [B]: []
      });
      await other.connect(TOKEN_ONLY, '');
      expect(await other.getDatabases()).toEqual(['orders (a-b:c)']);

      const colons = new D1Adapter();
      api({
        '/accounts': [
          { id: ACCOUNT_A, name: 'team:::prod' },
          { id: ACCOUNT_B, name: 'Other' }
        ],
        [A]: [{ uuid: U1, name: 'orders' }],
        [B]: []
      });
      await colons.connect(TOKEN_ONLY, '');
      expect(await colons.getDatabases()).toEqual(['orders (team:prod)']);
    });

    it('with an Account ID, never lists accounts and keeps plain names', async () => {
      api({ [A]: [{ uuid: U1, name: 'orders' }] });

      await adapter.connect({ ...TOKEN_ONLY, accountId: ACCOUNT_A }, '');

      expect(await adapter.getDatabases()).toEqual(['orders']);
      expect(calls('/accounts')).toHaveLength(0);
    });

    it('skips an account the token cannot list and says so in the note', async () => {
      api({
        '/accounts': [
          { id: ACCOUNT_A, name: 'Acme' },
          { id: ACCOUNT_B, name: 'Locked' }
        ],
        [A]: [{ uuid: U1, name: 'orders' }],
        [B]: forbidden
      });

      await adapter.connect(TOKEN_ONLY, '');

      expect(await adapter.getDatabases()).toEqual(['orders (Acme)']);
      expect(await adapter.getConnectionNote()).toMatch(/Skipped Locked/);
    });

    it('fails with the first error when no account can be listed', async () => {
      api({ '/accounts': [{ id: ACCOUNT_A, name: 'Acme' }], [A]: forbidden });
      await expect(adapter.connect(TOKEN_ONLY, '')).rejects.toThrow('Forbidden');
    });

    it('explains a token that cannot list accounts, with a code the test dialog classifies', async () => {
      api({ '/accounts': forbidden });

      const err = await adapter.connect(TOKEN_ONLY, '').catch(e => e);

      expect(err.message).toMatch(/Account ID/);
      expect(err.message).toMatch(/Account Settings: Read/);
      expect(err.code).toBe('D1_HTTP_403');
    });

    it('says so when the token sees no account', async () => {
      api({ '/accounts': [] });
      await expect(adapter.connect(TOKEN_ONLY, '')).rejects.toThrow(/any Cloudflare account/);
    });

    it('never puts the token in an error', async () => {
      api({ '/accounts': forbidden });
      const err = await adapter
        .connect({ ...TOKEN_ONLY, apiToken: 'sekrit-token' }, '')
        .catch(e => e);
      expect(`${err.message} ${String(err.cause)}`).not.toContain('sekrit-token');
    });

    describe('routing', () => {
      beforeEach(async () => {
        api({
          '/accounts': [
            { id: ACCOUNT_A, name: 'Acme' },
            { id: ACCOUNT_B, name: 'Beta' }
          ],
          [A]: [{ uuid: U1, name: 'orders' }],
          [B]: [
            { uuid: U2, name: 'billing' },
            { uuid: U3, name: 'orders' }
          ],
          [`${B}/${U2}/query`]: queryOk(),
          [`${A}/${U1}/raw`]: queryOk(),
          [`${B}/${U2}/raw`]: queryOk(),
          [`${B}/${U3}/raw`]: queryOk()
        });
        await adapter.connect(TOKEN_ONLY, '');
        fetchMock.mockClear();
      });

      const lastPath = () =>
        new URL(fetchMock.mock.calls.at(-1)![0] as string).pathname.replace('/client/v4', '');

      it('sends a query to the account and database it names', async () => {
        await adapter.query('SELECT 1', [], 'billing (Beta)');
        expect(lastPath()).toBe(`${B}/${U2}/raw`);
        await adapter.query('SELECT 1', [], 'orders (Acme)');
        expect(lastPath()).toBe(`${A}/${U1}/raw`);
      });

      it('routes every schema, table, view, trigger and row call by its database argument', async () => {
        const db = 'billing (Beta)';
        const expected = `${B}/${U2}/query`;
        const calls: Array<[string, () => Promise<unknown>]> = [
          ['getTables', () => adapter.getTables(db)],
          ['getColumns', () => adapter.getColumns(db, 't')],
          ['getIndexes', () => adapter.getIndexes(db, 't')],
          ['getForeignKeys', () => adapter.getForeignKeys(db, 't')],
          ['getCheckConstraints', () => adapter.getCheckConstraints(db, 't')],
          ['getPrimaryKeys', () => adapter.getPrimaryKeys(db, 't')],
          ['getView', () => adapter.getView(db, 'v').catch(() => undefined)],
          ['dropView', () => adapter.dropView(db, 'v')],
          [
            'createOrReplaceView',
            () => adapter.createOrReplaceView(db, { name: 'v', body: 'SELECT 1' })
          ],
          ['getTriggers', () => adapter.getTriggers(db)],
          ['getTrigger', () => adapter.getTrigger(db, 'tg').catch(() => undefined)],
          ['dropTrigger', () => adapter.dropTrigger(db, 'tg')],
          ['dropTable', () => adapter.dropTable(db, 't')],
          ['insertRow', () => adapter.insertRow(db, 't', { a: 1 })],
          ['updateRow', () => adapter.updateRow(db, 't', { id: 1 }, { a: 2 })],
          ['deleteRow', () => adapter.deleteRow(db, 't', { id: 1 })],
          [
            'buildEditabilityContext',
            () =>
              adapter.buildEditabilityContext(
                [{ name: 'a', type: 'TEXT', nullable: true, orgName: 'a', orgTable: 't' }],
                db
              )
          ]
        ];
        for (const [name, run] of calls) {
          fetchMock.mockClear();
          await run();
          expect(fetchMock.mock.calls.length, name).toBeGreaterThan(0);
          for (const [url] of fetchMock.mock.calls) {
            expect(new URL(url as string).pathname.replace('/client/v4', ''), name).toBe(expected);
          }
        }
      });

      it('resolves a bare name only when it is unique across the accounts', async () => {
        await adapter.query('SELECT 1', [], 'billing');
        expect(lastPath()).toBe(`${B}/${U2}/raw`);

        fetchMock.mockClear();
        await expect(adapter.query('SELECT 1', [], 'orders')).rejects.toThrow(/was not found/);
        expect(calls('/raw')).toHaveLength(0);
      });

      it('asks for a database when none is given and several are reachable', async () => {
        await expect(adapter.query('SELECT 1')).rejects.toThrow(/Choose a database/);
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('does not treat the legacy "main" as a database when several are reachable', async () => {
        await expect(adapter.query('SELECT 1', [], 'main')).rejects.toThrow(/was not found/);
      });

      it('re-lists once for an unknown name, then fails fast for 30 s', async () => {
        vi.useFakeTimers();
        try {
          vi.setSystemTime(Date.now() + 60_000);
          await expect(adapter.query('SELECT 1', [], 'ghost')).rejects.toThrow(/was not found/);
          const listings = () => calls('/accounts').length;
          expect(listings()).toBe(1);

          await expect(adapter.query('SELECT 1', [], 'ghost')).rejects.toThrow(/was not found/);
          expect(listings()).toBe(1);

          vi.setSystemTime(Date.now() + 31_000);
          await expect(adapter.query('SELECT 1', [], 'ghost')).rejects.toThrow(/was not found/);
          expect(listings()).toBe(2);
        } finally {
          vi.useRealTimers();
        }
      });

      it('finds a database created after the connection was listed', async () => {
        api({
          '/accounts': [
            { id: ACCOUNT_A, name: 'Acme' },
            { id: ACCOUNT_B, name: 'Beta' }
          ],
          [A]: [
            { uuid: U1, name: 'orders' },
            { uuid: U3, name: 'fresh' }
          ],
          [B]: [{ uuid: U2, name: 'billing' }],
          [`${A}/${U3}/raw`]: queryOk()
        });
        await adapter.query('SELECT 1', [], 'fresh (Acme)');
        expect(lastPath()).toBe(`${A}/${U3}/raw`);
      });
    });

    it('does not start a statement that was cancelled before it began', async () => {
      api({
        '/accounts': [{ id: ACCOUNT_A, name: 'Acme' }],
        [A]: [{ uuid: U1, name: 'orders' }]
      });
      await adapter.connect(TOKEN_ONLY, '');
      fetchMock.mockClear();
      const controller = new AbortController();
      controller.abort();

      await expect(adapter.execute('orders', 'SELECT 1', [], controller)).rejects.toMatchObject({
        code: 'ECANCEL'
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    describe('listing cache', () => {
      it('connect() plus the first getDatabases() is one listing; a later call after 15 s re-lists', async () => {
        api({
          '/accounts': [{ id: ACCOUNT_A, name: 'Acme' }],
          [A]: [{ uuid: U1, name: 'orders' }]
        });
        await adapter.connect(TOKEN_ONLY, '');
        await adapter.getDatabases();
        expect(calls('/d1/database')).toHaveLength(1);

        vi.useFakeTimers();
        try {
          vi.setSystemTime(Date.now() + 16_000);
          await adapter.getDatabases();
          expect(calls('/d1/database')).toHaveLength(2);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    describe('single database', () => {
      beforeEach(async () => {
        api({
          '/accounts': [{ id: ACCOUNT_A, name: 'Acme' }],
          [A]: [{ uuid: U1, name: 'orders' }],
          [`${A}/${U1}/raw`]: queryOk()
        });
        await adapter.connect(TOKEN_ONLY, '');
        fetchMock.mockClear();
      });

      it('uses it when no database is named, and for the legacy "main"', async () => {
        await adapter.query('SELECT 1');
        await adapter.query('SELECT 1', [], 'main');
        expect(calls('/raw')).toHaveLength(2);
        // 'main' needed no listing: it is not an unknown name when there is only one database.
        expect(calls('/accounts')).toHaveLength(0);
        expect(calls('/d1/database')).toHaveLength(0);
      });

      it('never sends a write for an unknown name to the one database', async () => {
        await expect(adapter.query('DELETE FROM t', [], 'other')).rejects.toThrow(/was not found/);
        expect(calls('/raw')).toHaveLength(0);
      });
    });

    describe('transactions', () => {
      beforeEach(async () => {
        api({
          '/accounts': [{ id: ACCOUNT_A, name: 'Acme' }],
          [A]: [
            { uuid: U1, name: 'orders' },
            { uuid: U2, name: 'billing' }
          ],
          [`${A}/${U1}/query`]: queryOk(),
          [`${A}/${U2}/query`]: queryOk()
        });
        await adapter.connect(TOKEN_ONLY, '');
        fetchMock.mockClear();
      });

      it('binds to the first write when begun without a database, and commits there', async () => {
        await adapter.beginTransaction();
        await adapter.insertRow('billing', 'invoices', { a: 1 });
        await adapter.updateRow('billing', 'invoices', { id: 1 }, { a: 2 });
        expect(fetchMock).not.toHaveBeenCalled();

        await adapter.commit();

        expect(calls('/query')).toHaveLength(1);
        expect(new URL(fetchMock.mock.calls[0][0] as string).pathname).toContain(`/${U2}/query`);
        expect(adapter.txDatabase).toBeUndefined();
      });

      it('treats two spellings of one database as the same transaction', async () => {
        const multi = new D1Adapter();
        api({
          '/accounts': [
            { id: ACCOUNT_A, name: 'Acme' },
            { id: ACCOUNT_B, name: 'Beta' }
          ],
          [A]: [{ uuid: U1, name: 'orders' }],
          [B]: [{ uuid: U2, name: 'billing' }],
          [`${A}/${U1}/query`]: queryOk()
        });
        await multi.connect(TOKEN_ONLY, '');

        await multi.beginTransaction('orders');
        await multi.insertRow('orders (Acme)', 't', { a: 1 });
        await multi.commit();

        expect(calls('/query')).toHaveLength(1);
      });

      it('refuses a write for another database inside one transaction', async () => {
        await adapter.beginTransaction('orders');
        await adapter.insertRow('orders', 't', { a: 1 });
        await expect(adapter.insertRow('billing', 't', { a: 1 })).rejects.toThrow(
          /covers one database/
        );
        await adapter.rollback();
        expect(adapter.txBuffer).toEqual([]);
        expect(adapter.txDatabase).toBeUndefined();
      });
    });

    describe('ping', () => {
      it('lists one database of the first account', async () => {
        api({
          '/accounts': [{ id: ACCOUNT_A, name: 'Acme' }],
          [A]: [{ uuid: U1, name: 'orders' }]
        });
        await adapter.connect(TOKEN_ONLY, '');
        fetchMock.mockClear();

        expect(await adapter.ping()).toBe(true);
        expect(fetchMock.mock.calls[0][0]).toBe(
          `https://api.cloudflare.com/client/v4${A}?per_page=1`
        );
      });

      it('asks about an account that holds a database, not the first one the token listed', async () => {
        api({
          '/accounts': [
            { id: ACCOUNT_A, name: 'Locked' },
            { id: ACCOUNT_B, name: 'Open' }
          ],
          [A]: forbidden,
          [B]: [{ uuid: U2, name: 'billing' }]
        });
        await adapter.connect(TOKEN_ONLY, '');
        expect(await adapter.getConnectionNote()).toBe(
          'Found 1 database. Skipped Locked: the token cannot list its D1 databases.'
        );
        fetchMock.mockClear();

        expect(await adapter.ping()).toBe(true);
        expect(fetchMock.mock.calls[0][0]).toContain(`/accounts/${ACCOUNT_B}/d1/database`);
      });

      it('pinned to a database in the second account, pings that account', async () => {
        api({
          '/accounts': [
            { id: ACCOUNT_A, name: 'Other' },
            { id: ACCOUNT_B, name: 'Mine' }
          ],
          [`${A}/${U2}`]: () =>
            jsonResponse(
              { success: false, result: null, errors: [{ code: 7003, message: 'Not found' }] },
              { ok: false, status: 404 }
            ),
          [`${B}/${U2}`]: { name: 'billing' }
        });
        await adapter.connect({ ...TOKEN_ONLY, databaseId: U2 }, '');
        expect(await adapter.getDatabases()).toEqual(['billing']);
        fetchMock.mockClear();

        expect(await adapter.ping()).toBe(true);
        expect(fetchMock.mock.calls[0][0]).toContain(`/accounts/${ACCOUNT_B}/d1/database/${U2}`);
      });

      it('is false when Cloudflare refuses', async () => {
        api({
          '/accounts': [{ id: ACCOUNT_A, name: 'Acme' }],
          [A]: [{ uuid: U1, name: 'orders' }]
        });
        await adapter.connect(TOKEN_ONLY, '');
        api({ [A]: forbidden });
        expect(await adapter.ping()).toBe(false);
      });
    });
  });

  describe('cloudflareApiBase', () => {
    it('is the real API unless the override names this machine over http', () => {
      const real = 'https://api.cloudflare.com/client/v4';
      expect(cloudflareApiBase({})).toBe(real);
      expect(
        cloudflareApiBase({ DARANG_CLOUDFLARE_API_BASE: 'http://127.0.0.1:4010/client/v4/' })
      ).toBe('http://127.0.0.1:4010/client/v4');
      expect(cloudflareApiBase({ DARANG_CLOUDFLARE_API_BASE: 'http://localhost:4010' })).toBe(
        'http://localhost:4010'
      );
      expect(
        cloudflareApiBase({ DARANG_CLOUDFLARE_API_BASE: 'https://evil.example/client/v4' })
      ).toBe(real);
      expect(
        cloudflareApiBase({ DARANG_CLOUDFLARE_API_BASE: 'http://evil.example/client/v4' })
      ).toBe(real);
      expect(cloudflareApiBase({ DARANG_CLOUDFLARE_API_BASE: 'not a url' })).toBe(real);
    });
  });

  describe('unsupported database-level operations', () => {
    it('throws for createDatabase/dropDatabase/editDatabase', async () => {
      await expect(adapter.createDatabase('x')).rejects.toThrow(/account-level/);
      await expect(adapter.dropDatabase('x')).rejects.toThrow(/account-level/);
      await expect(adapter.editDatabase('x', 'y')).rejects.toThrow(/account-level/);
    });
  });

  describe('dialect helpers', () => {
    it('quotes identifiers with double quotes', () => {
      expect(adapter.quoteIdentifier('my"col')).toBe('"my""col"');
    });

    it('returns SQLite-flavoured type keywords', () => {
      expect(adapter.getTypeKeywords()).toContain('INTEGER');
    });
  });
});
