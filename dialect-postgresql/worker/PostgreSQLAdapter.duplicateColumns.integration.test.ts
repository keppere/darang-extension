// Live check of results with two columns of one name. Not run in CI. Needs PG_TEST_URL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';

const url = process.env.PG_TEST_URL ? new URL(process.env.PG_TEST_URL) : undefined;
const JOIN = `SELECT a.id, a.name, b.id, b.name
              FROM (VALUES (1, 'left')) a(id, name) JOIN (VALUES (2, 'right')) b(id, name) ON true`;
const NAMES = ['id', 'name', 'id (2)', 'name (2)'];
const ROW = { id: 1, name: 'left', 'id (2)': 2, 'name (2)': 'right' };

describe.skipIf(!url)('PostgreSQLAdapter keeps every column of a join (live)', () => {
  const adapter = new PostgreSQLAdapter();

  beforeAll(async () => {
    await adapter.connect(
      {
        id: 'pg-duplicate-it',
        name: 'pg-duplicate-it',
        dialect: 'postgresql',
        host: url!.hostname,
        port: Number(url!.port || 5432),
        user: url!.username,
        database: 'postgres'
      },
      decodeURIComponent(url!.password)
    );
  });

  afterAll(() => adapter.disconnect());

  it.each([
    ['streamed', undefined],
    ['through a cursor', { maxRows: 100 }],
    ['read-only', { maxRows: 100, readOnly: true }]
  ])('%s', async (_how, opts) => {
    const result = await adapter.query(
      JOIN,
      [],
      'postgres',
      undefined,
      undefined,
      undefined,
      undefined,
      opts
    );
    expect(result.fields?.map(f => f.name)).toEqual(NAMES);
    expect(result.rows).toEqual([ROW]);
  });

  it('names the columns of each statement of a script', async () => {
    const result = await adapter.query('SELECT 1 AS a, 2 AS a; SELECT 3 AS b, 4 AS b;');
    expect(result.rows).toEqual([
      { a: 1, 'a (2)': 2 },
      { b: 3, 'b (2)': 4 }
    ]);
  });

  it('gives a statement without columns none of the names before it', async () => {
    const result = await adapter.query('SELECT 1 AS a; SELECT;');
    expect(result.rows).toEqual([{ a: 1 }, {}]);
  });
});
