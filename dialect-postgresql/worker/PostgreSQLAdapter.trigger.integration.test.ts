// Live check of reading a trigger back. Not run in CI. Needs PG_TEST_URL (a role with CREATEDB).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';

const url = process.env.PG_TEST_URL ? new URL(process.env.PG_TEST_URL) : undefined;
const database = `uat615_trg_${Date.now().toString(36)}`;

describe.skipIf(!url)('PostgreSQLAdapter reads a trigger (live)', () => {
  const adapter = new PostgreSQLAdapter();

  beforeAll(async () => {
    const config: ConnectionConfig = {
      id: 'pg-trigger-it',
      name: 'pg-trigger-it',
      dialect: 'postgresql',
      host: url!.hostname,
      port: Number(url!.port || 5432),
      user: url!.username,
      database: 'postgres'
    };
    await adapter.connect(config, decodeURIComponent(url!.password));
    await adapter.createDatabase(database);
    await adapter.query(
      `CREATE TABLE orders (id int, status text, "Odd, name" text);
       CREATE FUNCTION noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
       CREATE TRIGGER of_columns AFTER UPDATE OF status, "Odd, name" ON orders FOR EACH ROW EXECUTE FUNCTION noop();
       CREATE TRIGGER any_column AFTER UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION noop();`,
      [],
      database
    );
  });

  afterAll(async () => {
    await adapter.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`, [], 'postgres');
    await adapter.disconnect();
  });

  it('lists the columns of UPDATE OF by name', async () => {
    const trigger = await adapter.getTrigger(database, 'of_columns');
    expect(trigger.updateOfColumns).toEqual(['status', 'Odd, name']);
  });

  it('lists none for a trigger on every column', async () => {
    const trigger = await adapter.getTrigger(database, 'any_column');
    expect(trigger.updateOfColumns ?? []).toEqual([]);
  });
});
