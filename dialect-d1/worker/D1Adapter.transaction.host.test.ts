import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { D1Adapter } from './D1Adapter';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { FieldInfo } from '@shared/types/query.types';

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

function queryResponse(results: Record<string, unknown>[] = [], changes = 0): Response {
  return jsonResponse({
    success: true,
    result: [{ success: true, results, meta: { changes } }],
    errors: [],
    messages: []
  });
}

const CONFIG: ConnectionConfig = {
  id: 'conn-1',
  name: 'Test D1',
  dialect: 'd1',
  host: '',
  port: 0,
  user: '',
  accountId: '0123456789abcdef0123456789abcdef',
  databaseId: '11111111-2222-3333-4444-555555555555',
  apiToken: 'token-789'
};

describe('D1Adapter transactions with query()', () => {
  let adapter: D1Adapter;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ success: true, result: { name: 'my-db' }, errors: [], messages: [] })
    );
    adapter = new D1Adapter();
    await adapter.connect(CONFIG, '');
    fetchMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('discards buffered query() writes on rollback without sending any request', async () => {
    await adapter.beginTransaction('my-db');

    const onFields = vi.fn<(fields: FieldInfo[]) => void>();
    const onRows = vi.fn<(rows: Record<string, unknown>[]) => void>();
    const res = await adapter.query(
      'INSERT INTO ct (id, name) VALUES (?, ?)',
      [1, 'ghost'],
      'my-db',
      onRows,
      onFields
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(res).toMatchObject({
      rows: [],
      fields: [],
      affectedRows: 0,
      insertId: undefined,
      sql: 'INSERT INTO ct (id, name) VALUES (?, ?)'
    });
    expect(typeof res.executionTimeMs).toBe('number');
    expect(onFields).toHaveBeenCalledWith([]);
    expect(onRows).toHaveBeenCalledWith([]);

    await adapter.rollback();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(adapter.inTransaction).toBe(false);
    expect(adapter.txBuffer).toEqual([]);
  });

  it('commits buffered query() writes together with DML methods in one script', async () => {
    await adapter.beginTransaction('my-db');
    const params: unknown[] = [1, "O'Brien"];
    await adapter.query('INSERT INTO users (id, name) VALUES (?, ?);', params, 'my-db');
    // Mutating the caller's params array afterwards must not affect the buffered statement.
    params[1] = 'mutated';
    await adapter.insertRow('my-db', 'users', { id: 2, name: 'Ada' });
    await adapter.query('UPDATE users SET name = ? WHERE id = ?', ['Grace', 2], 'my-db');

    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(queryResponse());
    await adapter.commit();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    const body = JSON.parse(init.body) as { sql: string; params?: unknown[] };
    expect(body.sql).toBe(
      [
        'BEGIN TRANSACTION',
        `INSERT INTO users (id, name) VALUES (1, 'O''Brien')`,
        `INSERT INTO "users" ("id", "name") VALUES (2, 'Ada')`,
        `UPDATE users SET name = 'Grace' WHERE id = 2`,
        'COMMIT'
      ].join(';\n')
    );
    expect(body.params).toBeUndefined();
  });

  it('preserves "?" inside string literals and comments and keeps trailing line comments safe', async () => {
    await adapter.beginTransaction('my-db');
    await adapter.query("INSERT INTO notes (body) VALUES ('why?') -- keep?", [], 'my-db');
    await adapter.query("INSERT INTO notes (body, tag) VALUES ('what?', ?)", ['ok'], 'my-db');
    await adapter.query(
      'INSERT INTO notes (body, tag) VALUES (?2, ?1)',
      ['first', 'second'],
      'my-db'
    );

    fetchMock.mockResolvedValueOnce(queryResponse());
    await adapter.commit();

    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    const body = JSON.parse(init.body) as { sql: string };
    expect(body.sql).toBe(
      [
        'BEGIN TRANSACTION',
        "INSERT INTO notes (body) VALUES ('why?') -- keep?\n",
        "INSERT INTO notes (body, tag) VALUES ('what?', 'ok')",
        "INSERT INTO notes (body, tag) VALUES ('second', 'first')",
        'COMMIT'
      ].join(';\n')
    );
  });

  it('executes reads immediately inside an open transaction without buffering them', async () => {
    await adapter.beginTransaction('my-db');
    await adapter.query('INSERT INTO ct VALUES (1)', [], 'my-db');
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(queryResponse([{ n: 0 }]));
    const selectRes = await adapter.query<{ n: number }>(
      'SELECT count(*) AS n FROM ct',
      [],
      'my-db'
    );
    expect(selectRes.rows).toEqual([{ n: 0 }]);

    fetchMock.mockResolvedValueOnce(queryResponse([{ x: 1 }]));
    const cteRes = await adapter.query<{ x: number }>(
      'WITH c AS (SELECT 1 AS x) SELECT x FROM c',
      [],
      'my-db'
    );
    expect(cteRes.rows).toEqual([{ x: 1 }]);

    fetchMock.mockResolvedValueOnce(queryResponse([{ name: 'a' }]));
    const pragmaRes = await adapter.query<{ name: string }>('PRAGMA table_info("ct")', [], 'my-db');
    expect(pragmaRes.rows).toEqual([{ name: 'a' }]);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(adapter.txBuffer).toHaveLength(1);

    await adapter.rollback();
  });

  it('does not buffer background or readOnly query() calls while a transaction is open', async () => {
    await adapter.beginTransaction('my-db');
    await adapter.query('INSERT INTO ct VALUES (1)', [], 'my-db');

    fetchMock.mockResolvedValueOnce(queryResponse([{ n: 0 }]));
    const bgRes = await adapter.query<{ n: number }>(
      'SELECT count(*) AS n FROM ct',
      [],
      'my-db',
      undefined,
      undefined,
      'sql',
      undefined,
      { background: true }
    );
    expect(bgRes.rows).toEqual([{ n: 0 }]);

    fetchMock.mockResolvedValueOnce(queryResponse([], 1));
    await adapter.query(
      'INSERT INTO ct VALUES (99)',
      [],
      'my-db',
      undefined,
      undefined,
      'sql',
      undefined,
      { background: true }
    );

    fetchMock.mockResolvedValueOnce(queryResponse([{ n: 1 }]));
    const roRes = await adapter.query<{ n: number }>(
      'SELECT count(*) AS n FROM ct',
      [],
      'my-db',
      undefined,
      undefined,
      'sql',
      undefined,
      { readOnly: true }
    );
    expect(roRes.rows).toEqual([{ n: 1 }]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(adapter.txBuffer).toHaveLength(1);

    await adapter.rollback();
  });

  it('buffers DDL and data-modifying CTEs inside a transaction', async () => {
    await adapter.beginTransaction('my-db');
    await adapter.query('CREATE TABLE tmp (id INTEGER)', [], 'my-db');
    await adapter.query('WITH s AS (SELECT 1 AS id) INSERT INTO tmp SELECT id FROM s', [], 'my-db');
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(queryResponse());
    await adapter.commit();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    const body = JSON.parse(init.body) as { sql: string };
    expect(body.sql).toBe(
      [
        'BEGIN TRANSACTION',
        'CREATE TABLE tmp (id INTEGER)',
        'WITH s AS (SELECT 1 AS id) INSERT INTO tmp SELECT id FROM s',
        'COMMIT'
      ].join(';\n')
    );
  });

  it('handles multi-statement query() inside a transaction per statement', async () => {
    await adapter.beginTransaction('my-db');

    const writeBatchRes = await adapter.query(
      'INSERT INTO ct VALUES (1); INSERT INTO ct VALUES (?);',
      [2],
      'my-db'
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(writeBatchRes.rows).toEqual([]);
    expect(writeBatchRes.affectedRows).toBe(0);

    fetchMock.mockResolvedValueOnce(queryResponse([{ n: 0 }]));
    const mixedRes = await adapter.query<{ n: number }>(
      'INSERT INTO ct VALUES (3); SELECT count(*) AS n FROM ct;',
      [],
      'my-db'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mixedRes.rows).toEqual([{ n: 0 }]);

    fetchMock.mockResolvedValueOnce(queryResponse());
    await adapter.commit();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, init] = fetchMock.mock.calls[1] as [string, { body: string }];
    const body = JSON.parse(init.body) as { sql: string };
    expect(body.sql).toBe(
      [
        'BEGIN TRANSACTION',
        'INSERT INTO ct VALUES (1)',
        'INSERT INTO ct VALUES (2)',
        'INSERT INTO ct VALUES (3)',
        'COMMIT'
      ].join(';\n')
    );
  });

  it('rejects a query() write targeting another database inside an open transaction', async () => {
    await adapter.beginTransaction('my-db');
    await expect(adapter.query('INSERT INTO ct VALUES (1)', [], 'other-db')).rejects.toThrow(
      /covers one database/
    );
    await adapter.rollback();
  });
});
