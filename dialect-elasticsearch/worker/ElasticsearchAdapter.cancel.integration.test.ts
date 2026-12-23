import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from '@elastic/elasticsearch';
import { ElasticsearchAdapter } from './ElasticsearchAdapter';

// Run against the lab container (`/lab up elasticsearch`, port 19200) with ES_TEST_PORT=19200, or
// any local 8.x on 9200. Skips when nothing answers.
const PORT = Number(process.env.ES_TEST_PORT ?? 9200);
const INDEX = 'darang_cancel_t';
const DOCS = 500;

async function reachable(): Promise<boolean> {
  const client = new Client({
    node: `http://127.0.0.1:${PORT}`,
    maxRetries: 0,
    requestTimeout: 1000
  });
  try {
    return Boolean(await client.ping());
  } catch {
    return false;
  } finally {
    await client.close().catch(() => undefined);
  }
}

const isReachable = await reachable();

describe.runIf(isReachable)('Elasticsearch cancel and row cap (live)', () => {
  let adapter: ElasticsearchAdapter;
  let admin: Client;

  beforeAll(async () => {
    admin = new Client({ node: `http://127.0.0.1:${PORT}` });
    await admin.indices.delete({ index: INDEX }, { ignore: [404] });
    const operations: unknown[] = [];
    for (let i = 1; i <= DOCS; i++) {
      operations.push({ index: { _index: INDEX } }, { n: i });
    }
    await admin.bulk({ refresh: true, operations: operations as never });
    adapter = new ElasticsearchAdapter();
    await adapter.connect(
      {
        id: 'es-cancel',
        name: 'es',
        host: '127.0.0.1',
        port: PORT,
        user: '',
        dialect: 'elasticsearch'
      },
      ''
    );
  });

  afterAll(async () => {
    await adapter?.disconnect();
    await admin?.indices.delete({ index: INDEX }, { ignore: [404] });
    await admin?.close();
  });

  it('SQL: maxRows stops at the cap and sets truncated', async () => {
    const res = await adapter.query(
      `SELECT n FROM ${INDEX}`,
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      {
        maxRows: 10
      }
    );
    expect(res.rows).toHaveLength(10);
    expect(res.truncated).toBe(true);
  });

  it('SQL: a cap equal to the row count is not truncated', async () => {
    const res = await adapter.query(
      `SELECT n FROM ${INDEX}`,
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      {
        maxRows: DOCS
      }
    );
    expect(res.rows).toHaveLength(DOCS);
    expect(res.truncated).toBeUndefined();
  });

  it('ES|QL: maxRows appends a limit and truncates', async () => {
    const res = await adapter.query(
      `FROM ${INDEX} | KEEP n`,
      [],
      undefined,
      undefined,
      undefined,
      'esql',
      undefined,
      {
        maxRows: 7
      }
    );
    expect(res.rows).toHaveLength(7);
    expect(res.truncated).toBe(true);
  });

  it('cancelQuery aborts that one request with ECANCEL, and the adapter keeps working', async () => {
    const pending = adapter.query(
      `SELECT n FROM ${INDEX}`,
      [],
      undefined,
      undefined,
      undefined,
      'sql',
      undefined,
      { queryId: 'q-cancel' }
    );
    const outcome = pending.then(
      () => 'finished',
      (err: { code?: string }) => err.code
    );
    expect(await adapter.cancelQuery('q-cancel')).toBe(true);
    expect(await outcome).toBe('ECANCEL');

    const after = await adapter.query(`SELECT n FROM ${INDEX} LIMIT 3`);
    expect(after.rows).toHaveLength(3);
    expect(await adapter.cancelQuery('q-cancel')).toBe(false);
  });

  it('terminate() aborts in-flight work without breaking the adapter', async () => {
    const pending = adapter.query(`SELECT n FROM ${INDEX}`);
    const outcome = pending.then(
      () => 'finished',
      (err: { code?: string }) => err.code
    );
    await adapter.terminate();
    expect(await outcome).toBe('ECANCEL');
    const after = await adapter.query(`SELECT n FROM ${INDEX} LIMIT 2`);
    expect(after.rows).toHaveLength(2);
  });
});
