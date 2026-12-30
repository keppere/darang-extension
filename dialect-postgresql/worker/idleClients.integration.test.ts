import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { MAX_IDLE_DATABASES } from './idleClients';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';

const url = process.env.PG_TEST_URL;
const NAMES = Array.from({ length: 9 }, (_, i) => `darang_idle_${i}`);

describe.skipIf(!url)('connections left in databases that were only looked at', () => {
  const adapter = new PostgreSQLAdapter();
  let admin: Client;

  const openConnections = async () => {
    const { rows } = await admin.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = ANY($1)',
      [NAMES]
    );
    return rows[0].count;
  };

  beforeAll(async () => {
    admin = new Client({ connectionString: url });
    await admin.connect();
    for (const name of NAMES) {
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      await admin.query(`CREATE DATABASE ${name}`);
    }
    const { hostname, port, username, password, pathname } = new URL(url!);
    await adapter.connect(
      {
        id: 'idle',
        name: 'idle',
        dialect: 'postgresql',
        host: hostname,
        port: Number(port),
        user: username,
        database: pathname.slice(1)
      },
      password
    );
    await adapter.getDatabases();
  }, 60_000);

  afterAll(async () => {
    await adapter.disconnect();
    for (const name of NAMES) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  }, 60_000);

  it('keeps those of a few databases, and reads the others again', async () => {
    for (const name of NAMES) await adapter.getTables(name);
    await expect.poll(openConnections).toBeLessThanOrEqual(MAX_IDLE_DATABASES + 1);
    await expect(adapter.getTables(NAMES[0])).resolves.toEqual([]);
  });

  it('leaves a running query of a database not used since alone', async () => {
    const slow = adapter.query('SELECT 1 AS one FROM pg_sleep(1)', [], NAMES[0]);
    for (const name of NAMES.slice(1)) await adapter.getTables(name);
    expect((await slow).rows).toHaveLength(1);
  });
});
