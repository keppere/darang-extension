// The grid edits and deletes a new row by the key the insert reports, so the key must never be a guess.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';

const testUrl = process.env.PG_TEST_URL;
const SCHEMA = 'uat615_insert';

describe.skipIf(!testUrl)('PostgreSQL insertRow (live)', { timeout: 30_000 }, () => {
  const adapter = new PostgreSQLAdapter();
  const url = new URL(testUrl ?? 'postgresql://localhost/none');
  const database = url.pathname.slice(1);
  const insert = (table: string, values: Record<string, unknown>) =>
    adapter.insertRow(`${database}::${SCHEMA}`, table, values);

  beforeAll(async () => {
    await adapter.connect(
      {
        id: 'insert',
        name: 'insert',
        dialect: 'postgresql',
        host: url.hostname,
        port: Number(url.port),
        user: url.username,
        database
      } as ConnectionConfig,
      decodeURIComponent(url.password)
    );
    await adapter.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await adapter.query(`CREATE SCHEMA ${SCHEMA}`);
    await adapter.query(
      `CREATE TABLE ${SCHEMA}.items (qty int, item_id serial PRIMARY KEY, code uuid DEFAULT gen_random_uuid())`
    );
  });
  afterAll(async () => {
    await adapter.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await adapter.disconnect();
  });

  it('reports the row as it was stored, not the first number in it as its key', async () => {
    const inserted = await insert('items', { qty: 42 });
    expect(inserted).toEqual({
      affectedRows: 1,
      row: { qty: 42, item_id: 1, code: expect.stringMatching(/^[0-9a-f-]{36}$/) }
    });
  });

  it('reports a row made of defaults only', async () => {
    expect((await insert('items', {})).row).toMatchObject({ qty: null, item_id: 2 });
  });
});
