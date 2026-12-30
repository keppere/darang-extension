// Live check that a trigger is known by its table. Not run in CI. Needs PG_TEST_URL (a role with CREATEDB).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { TriggerDefinition } from '@shared/types/query.types';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';

const url = process.env.PG_TEST_URL ? new URL(process.env.PG_TEST_URL) : undefined;
const database = 'uat646_triggers';

describe.skipIf(!url)('PostgreSQLAdapter: two triggers of one name (live)', () => {
  const adapter = new PostgreSQLAdapter();
  const dropDatabase = () =>
    adapter.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`, [], 'postgres');
  /** `table timing` of every trigger named `audit` or `audit2`, by name and table. */
  const triggers = async () =>
    (await adapter.getTriggers(database, 'public'))
      .map(t => `${t.name} ${t.timing} ${t.event} ${t.table}`)
      .sort();
  const audit = (table: string, more: Partial<TriggerDefinition> = {}): TriggerDefinition => ({
    name: 'audit',
    timing: 'AFTER',
    event: 'INSERT',
    table,
    body: 'EXECUTE FUNCTION noop()',
    ...more
  });

  beforeAll(async () => {
    const config: ConnectionConfig = {
      id: 'pg-trigger-table-it',
      name: 'pg-trigger-table-it',
      dialect: 'postgresql',
      host: url!.hostname,
      port: Number(url!.port || 5432),
      user: url!.username,
      database: 'postgres'
    };
    await adapter.connect(config, decodeURIComponent(url!.password));
    await dropDatabase();
    await adapter.createDatabase(database);
    await adapter.query(
      `CREATE FUNCTION noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;`,
      [],
      database
    );
  });

  beforeEach(async () => {
    await adapter.query(
      `DROP TABLE IF EXISTS a, b, c;
       CREATE TABLE a (id int); CREATE TABLE b (id int); CREATE TABLE c (id int);
       CREATE TRIGGER audit AFTER INSERT ON a FOR EACH ROW EXECUTE FUNCTION noop();
       CREATE TRIGGER audit BEFORE DELETE ON b FOR EACH ROW EXECUTE FUNCTION noop();`,
      [],
      database
    );
  });

  afterAll(async () => {
    await dropDatabase();
    await adapter.disconnect();
  });

  it('creates one on another table and leaves the others', async () => {
    await adapter.createTrigger(database, audit('c'), 'public');
    expect(await triggers()).toEqual([
      'audit AFTER INSERT a',
      'audit AFTER INSERT c',
      'audit BEFORE DELETE b'
    ]);
  });

  it('refuses a name that is taken on that table, and keeps the trigger that has it', async () => {
    await expect(
      adapter.createTrigger(database, audit('a', { timing: 'BEFORE' }), 'public')
    ).rejects.toThrow(/already exists/);
    expect(await triggers()).toEqual(['audit AFTER INSERT a', 'audit BEFORE DELETE b']);
  });

  it('reads and drops the one of the table', async () => {
    expect(await adapter.getTrigger(database, 'audit', 'public', 'b')).toMatchObject({
      table: 'b',
      timing: 'BEFORE'
    });
    await adapter.dropTrigger(database, 'audit', 'public', 'b');
    expect(await triggers()).toEqual(['audit AFTER INSERT a']);
  });

  it('takes none of them when the table is not given, and says which there are', async () => {
    await expect(adapter.getTrigger(database, 'audit', 'public')).rejects.toThrow(/a, b/);
    await expect(adapter.dropTrigger(database, 'audit', 'public')).rejects.toThrow(/a, b/);
    expect(await triggers()).toHaveLength(2);
  });

  it('alters the one of its old table', async () => {
    await adapter.updateTrigger(database, 'audit', audit('b', { name: 'audit2' }), 'public', 'b');
    expect(await triggers()).toEqual(['audit AFTER INSERT a', 'audit2 AFTER INSERT b']);
  });

  it('moves one to another table', async () => {
    await adapter.updateTrigger(database, 'audit', audit('c'), 'public', 'b');
    expect(await triggers()).toEqual(['audit AFTER INSERT a', 'audit AFTER INSERT c']);
  });

  it('keeps both when the table it moves to has one of that name', async () => {
    await expect(
      adapter.updateTrigger(database, 'audit', audit('a'), 'public', 'b')
    ).rejects.toThrow(/already exists/);
    expect(await triggers()).toEqual(['audit AFTER INSERT a', 'audit BEFORE DELETE b']);
  });
});
