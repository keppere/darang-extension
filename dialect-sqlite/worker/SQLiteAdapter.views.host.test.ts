import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { SQLiteAdapter } from './SQLiteAdapter';

describe('what of a result over a view can be edited', () => {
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
      CREATE VIEW pairs AS SELECT p.id, c.name FROM a p JOIN "a" c ON c.boss = p.id;`);
  });
  afterEach(() => adapter.disconnect());

  it.each([
    ['plain', true],
    ['both', false],
    ['over', false],
    ['pairs', false]
  ])('%s: %s', async (view, isEditable) => {
    const sql = `SELECT * FROM "${view}"`;
    const { fields } = await adapter.query(sql);
    const { canEdit, canInsert } = await adapter.buildEditabilityContext(fields, 'main', sql);
    expect({ canEdit, canInsert }).toEqual({ canEdit: isEditable, canInsert: isEditable });
    expect(fields.map(f => f.isEditable)).toEqual([isEditable, isEditable]);
  });
});
