import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';

const url = process.env.PG_TEST_URL ? new URL(process.env.PG_TEST_URL) : undefined;
const SCHEMA = `darang_views_${process.pid}`;

describe.skipIf(!url)('saving a PostgreSQL view (live)', () => {
  const adapter = new PostgreSQLAdapter();
  const database = url?.pathname.slice(1) || 'postgres';
  const rows = async (sql: string) => (await adapter.query(sql, [], database)).rows;
  const views = () =>
    rows(
      `SELECT relname AS name, reloptions::text AS options, relacl IS NOT NULL AS has_grants
         FROM pg_class WHERE relkind = 'v' AND relnamespace = '${SCHEMA}'::regnamespace ORDER BY 1`
    );

  beforeAll(async () => {
    await adapter.connect(
      {
        id: 'pg-view',
        name: 'pg-view',
        dialect: 'postgresql',
        host: url!.hostname,
        port: Number(url!.port) || 5432,
        user: url!.username,
        database
      },
      decodeURIComponent(url!.password)
    );
    await rows(`CREATE SCHEMA ${SCHEMA}`);
    await rows(`CREATE TABLE ${SCHEMA}.t (id int, n int)`);
    await rows(
      `CREATE VIEW ${SCHEMA}.v WITH (security_barrier=true, check_option=local) AS SELECT id FROM ${SCHEMA}.t`
    );
    await rows(`GRANT SELECT ON ${SCHEMA}.v TO PUBLIC`);
  });

  afterAll(async () => {
    await rows(`DROP SCHEMA ${SCHEMA} CASCADE`);
    await adapter.disconnect();
  });

  it('keeps the options of the view, under a new name too', async () => {
    const view = await adapter.getView(database, 'v', SCHEMA);
    await adapter.createOrReplaceView(database, view, SCHEMA, 'v');
    const kept = { options: '{security_barrier=true,check_option=local}', has_grants: true };
    expect(await views()).toEqual([{ name: 'v', ...kept }]);

    const result = await adapter.createOrReplaceView(
      database,
      { ...view, name: 'renamed' },
      SCHEMA,
      'v'
    );
    expect(result.isRenamed).toBe(true);
    expect(await views()).toEqual([{ name: 'renamed', ...kept }]);
  });

  it('keeps the old name when the new text is refused', async () => {
    const before = await views();
    const broken = { name: 'other', body: `SELECT nope FROM ${SCHEMA}.t` };
    await expect(adapter.createOrReplaceView(database, broken, SCHEMA, 'renamed')).rejects.toThrow(
      /nope/
    );
    expect(await views()).toEqual(before);
  });
});
