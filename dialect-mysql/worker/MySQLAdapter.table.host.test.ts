import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ColumnDefinition, IndexDefinition, TableDefinition } from '@shared/types/query.types';
import { buildMySQLPreviewSQL } from '../shared/mysqlSqlBuilder';
import { MySQLAdapter } from './MySQLAdapter';

const column = (name: string, over: Partial<ColumnDefinition> = {}): ColumnDefinition => ({
  name,
  type: 'VARCHAR',
  length: '50',
  nullable: false,
  isPrimaryKey: false,
  isAutoIncrement: false,
  isUnique: false,
  ...over
});
const index = (name: string, over: Partial<IndexDefinition> = {}): IndexDefinition => ({
  name,
  columns: ['title'],
  unique: false,
  indexType: 'BTREE',
  isPrimary: false,
  ...over
});

describe('MySQLAdapter createTable runs what the preview shows', () => {
  let adapter: MySQLAdapter;
  let sent: string[];

  beforeEach(() => {
    adapter = new MySQLAdapter();
    sent = [];
    vi.spyOn(adapter, 'query').mockImplementation(async (sql: string) => {
      sent.push(sql);
      return { rows: [], fields: [], affectedRows: 0, executionTimeMs: 0, sql };
    });
  });

  /** The lines between the parentheses of CREATE TABLE. */
  const body = (sql: string) => sql.slice(sql.indexOf('(\n'), sql.indexOf('\n)'));

  it.each<[string, Partial<TableDefinition>, string]>([
    [
      'a default with an apostrophe and a backslash',
      { columns: [column('title', { defaultValue: "it's a \\ b" })] },
      "DEFAULT 'it''s a \\\\ b'"
    ],
    [
      'a date default',
      { columns: [column('d', { type: 'DATE', length: undefined, defaultValue: '2024-01-01' })] },
      "DEFAULT '2024-01-01'"
    ],
    [
      'the date of today, which MySQL takes only as an expression',
      { columns: [column('d', { type: 'DATE', length: undefined, defaultValue: 'CURRENT_DATE' })] },
      'DEFAULT (CURRENT_DATE)'
    ],
    [
      'a text that starts with a keyword',
      { columns: [column('title', { defaultValue: 'True story' })] },
      "DEFAULT 'True story'"
    ],
    [
      'a FULLTEXT index',
      { indexes: [index('ft', { indexType: 'FULLTEXT' })] },
      'FULLTEXT KEY `ft` (`title`)'
    ],
    [
      'a HASH index with a prefix',
      { indexes: [index('h', { indexType: 'HASH', prefixLengths: [8] })] },
      'KEY `h` (`title`(8)) USING HASH'
    ],
    [
      'one key for a unique column that already has its index',
      { columns: [column('title', { isUnique: true })], indexes: [index('t', { unique: true })] },
      'UNIQUE KEY `t` (`title`)'
    ]
  ])('%s', async (_what, over, expected) => {
    const def: TableDefinition = {
      name: 'posts',
      columns: [column('title')],
      indexes: [],
      ...over
    };
    await adapter.createTable('db', def);
    expect(body(sent[0])).toContain(expected);
    expect(body(sent[0])).toBe(body(buildMySQLPreviewSQL(def, 'create')));
  });
});
