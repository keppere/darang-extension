import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { SQLiteAdapter } from './SQLiteAdapter';

describe('what of a result over views and subqueries can be edited', () => {
  let adapter: SQLiteAdapter;
  beforeEach(async () => {
    adapter = new SQLiteAdapter();
    const config = { id: 't', name: 't', dialect: 'sqlite', host: '', port: 0, user: '' };
    await adapter.connect({ ...config, filePath: ':memory:' } as ConnectionConfig, '');
    adapter.requireDb().exec(`
      CREATE TABLE a (id INTEGER PRIMARY KEY, name TEXT, boss INT);
      CREATE TABLE b (id INTEGER PRIMARY KEY, name TEXT);
      CREATE VIEW plain AS SELECT id, name FROM a WHERE id > 0;
      CREATE VIEW both AS SELECT id, name FROM a UNION ALL SELECT id, name FROM b;
      CREATE VIEW over AS SELECT * FROM both;
      CREATE VIEW pairs AS SELECT p.id, c.name FROM a p JOIN "a" c ON c.boss = p.id;
      CREATE VIEW again AS WITH x AS (SELECT * FROM a) SELECT p.id, c.name FROM x p JOIN x c ON c.boss = p.id;
      CREATE VIEW nested AS SELECT p.id, a.name FROM plain p JOIN a ON a.boss = p.id;`);
  });
  afterEach(() => adapter.disconnect());

  it.each([
    ['a view of one table', 'SELECT * FROM plain', true],
    ['a view beside another table', 'SELECT p.id, p.name FROM plain p JOIN b ON b.id = p.id', true],
    ['a UNION in a view', 'SELECT * FROM "both"', false],
    ['a view of that view', 'SELECT * FROM over', false],
    ['a self-join in a view', 'SELECT * FROM pairs', false],
    ['a CTE read twice in a view', 'SELECT * FROM again', false],
    ['a view that reads a view and its table', 'SELECT * FROM nested', false],
    [
      'a view beside its own table',
      'SELECT p.id, a.name FROM plain p JOIN a ON a.boss = p.id',
      false
    ],
    [
      'a view read twice',
      'SELECT p.id, c.name FROM main.plain p JOIN Plain c ON c.id > p.id',
      false
    ],
    ['a UNION of views', 'SELECT id, name FROM plain UNION SELECT id, name FROM b', false],
    [
      'a subquery on the same table',
      'SELECT id, (SELECT c.name FROM a c WHERE c.boss = a.id) AS name FROM a',
      false
    ],
    [
      'a subquery on another table',
      'SELECT id, name, (SELECT count(*) FROM b WHERE b.id = a.id) AS n FROM a',
      true
    ]
  ])('%s: %s', async (_what, sql, isEditable) => {
    const { fields } = await adapter.query(sql);
    const { canEdit, canInsert } = await adapter.buildEditabilityContext(fields, 'main', sql);
    expect({ canEdit, canInsert }).toEqual({ canEdit: isEditable, canInsert: isEditable });
    expect(fields.slice(0, 2).map(f => f.isEditable)).toEqual([isEditable, isEditable]);
  });
});
