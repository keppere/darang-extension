import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { D1Adapter } from './D1Adapter';

const reply = (result: unknown): Response =>
  ({
    ok: true,
    status: 200,
    json: async () => ({ success: true, result, errors: [] })
  }) as Response;

describe('D1Adapter views', () => {
  let adapter: D1Adapter;
  const fetchMock = vi.fn<typeof fetch>();
  const sentSql = () =>
    fetchMock.mock.calls.map(([, init]) => {
      const { sql, batch } = JSON.parse(String(init?.body)) as Partial<Record<string, unknown>>;
      return sql ?? (batch as { sql: string }[]).map(statement => statement.sql);
    });

  beforeEach(async () => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset().mockResolvedValue(reply({ name: 'my-db' }));
    adapter = new D1Adapter();
    await adapter.connect(
      {
        id: 'c',
        name: 'c',
        dialect: 'd1',
        host: '',
        port: 0,
        user: '',
        accountId: '0123456789abcdef0123456789abcdef',
        databaseId: '11111111-2222-3333-4444-555555555555',
        apiToken: 'token'
      },
      ''
    );
    fetchMock.mockReset().mockResolvedValue(reply([{ success: true, results: [] }]));
  });

  afterEach(() => vi.unstubAllGlobals());

  it('saves a renamed view in one request, with its column list and triggers', async () => {
    fetchMock.mockResolvedValueOnce(
      reply([
        {
          success: true,
          results: [
            { name: 'v', type: 'view', sql: 'CREATE VIEW v (a) AS SELECT 1' },
            {
              name: 'tr',
              type: 'trigger',
              sql: 'CREATE TRIGGER tr INSTEAD OF INSERT ON v BEGIN SELECT 1; END'
            }
          ]
        }
      ])
    );
    const result = await adapter.createOrReplaceView(
      'my-db',
      { name: 'w', body: 'SELECT 2 -- two' },
      undefined,
      'v'
    );
    expect(result).toEqual({ warnings: [], isRenamed: true });
    expect(sentSql()[1]).toEqual([
      'DROP VIEW "v"',
      'CREATE VIEW "w" (a) AS SELECT 2 -- two',
      'SELECT 1 FROM "w" LIMIT 0',
      'CREATE TRIGGER tr INSTEAD OF INSERT ON "w" BEGIN SELECT 1; END'
    ]);
  });

  it('only creates a new view, so that a taken name is refused', async () => {
    await adapter.createOrReplaceView('my-db', { name: 'v', body: 'SELECT 1' });
    expect(sentSql()).toEqual([['CREATE VIEW "v" AS SELECT 1', 'SELECT 1 FROM "v" LIMIT 0']]);
  });
});
