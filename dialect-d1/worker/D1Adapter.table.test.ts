import { describe, expect, it, vi } from 'vitest';
import type { TableDefinition } from '@shared/types/query.types';
import { D1Adapter } from './D1Adapter';

interface MockDbState {
  master: Array<{ type: string; name: string; tbl_name: string; sql: string | null }>;
  tableInfo: Record<
    string,
    Array<{
      cid: number;
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
      hidden: number;
    }>
  >;
  foreignKeys: Record<
    string,
    Array<{
      id: number;
      seq: number;
      table: string;
      from: string;
      to: string;
      on_update: string;
      on_delete: string;
    }>
  >;
  indexes?: Record<
    string,
    Array<{ name: string; unique: number; origin: string; partial: number }>
  >;
  sequence?: Record<string, number>;
}

function attachMockExecute(adapter: D1Adapter, state: MockDbState) {
  const executedWrites: Array<{ db: string | undefined; sql: string }> = [];
  const spy = vi.spyOn(adapter, 'execute').mockImplementation(async (db, sql, params) => {
    const trimmed = sql.trim();
    if (/^SELECT name, type, sql FROM sqlite_master/i.test(trimmed)) {
      return [
        {
          success: true,
          results: state.master.filter(r => r.type === 'table' || r.type === 'view')
        }
      ];
    }
    if (/^SELECT type, name, tbl_name, sql FROM sqlite_master/i.test(trimmed)) {
      return [{ success: true, results: state.master }];
    }
    if (/^SELECT sql FROM sqlite_master WHERE type='table'/i.test(trimmed)) {
      const name = String(params?.[0] ?? '');
      const row = state.master.find(r => r.type === 'table' && r.name === name);
      return [{ success: true, results: row ? [{ sql: row.sql }] : [] }];
    }
    if (/^SELECT seq FROM sqlite_sequence WHERE name = \?/i.test(trimmed)) {
      const name = String(params?.[0] ?? '');
      const seq = state.sequence?.[name];
      return [{ success: true, results: seq !== undefined ? [{ seq }] : [] }];
    }
    if (/^PRAGMA table_list/i.test(trimmed)) {
      return [{ success: true, results: [] }];
    }
    const xinfoMatch = trimmed.match(/^PRAGMA table_xinfo\("(.+)"\)$/i);
    if (xinfoMatch) {
      const tbl = xinfoMatch[1].replace(/""/g, '"');
      return [{ success: true, results: state.tableInfo[tbl] ?? [] }];
    }
    const fkMatch = trimmed.match(/^PRAGMA foreign_key_list\("(.+)"\)$/i);
    if (fkMatch) {
      const tbl = fkMatch[1].replace(/""/g, '"');
      return [{ success: true, results: state.foreignKeys[tbl] ?? [] }];
    }
    const idxMatch = trimmed.match(/^PRAGMA index_list\("(.+)"\)$/i);
    if (idxMatch) {
      const tbl = idxMatch[1].replace(/""/g, '"');
      return [{ success: true, results: state.indexes?.[tbl] ?? [] }];
    }
    if (/^BEGIN TRANSACTION/i.test(trimmed)) {
      executedWrites.push({ db, sql: trimmed });
      return [{ success: true, results: [] }];
    }
    return [{ success: true, results: [] }];
  });
  return { spy, executedWrites };
}

describe('D1Adapter.editTable', () => {
  it('uses native ALTER TABLE (no rebuild) even when a child has ON DELETE CASCADE', async () => {
    const adapter = new D1Adapter();
    const { executedWrites } = attachMockExecute(adapter, {
      master: [
        {
          type: 'table',
          name: 'parent',
          tbl_name: 'parent',
          sql: 'CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT)'
        },
        {
          type: 'table',
          name: 'child',
          tbl_name: 'child',
          sql: 'CREATE TABLE child (id INTEGER PRIMARY KEY, pid INT REFERENCES parent(id) ON DELETE CASCADE)'
        }
      ],
      tableInfo: {
        parent: [
          { cid: 0, name: 'id', type: 'INTEGER', notnull: 0, dflt_value: null, pk: 1, hidden: 0 },
          { cid: 1, name: 'name', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0, hidden: 0 }
        ]
      },
      foreignKeys: {
        parent: [],
        child: [
          {
            id: 0,
            seq: 0,
            table: 'parent',
            from: 'pid',
            to: 'id',
            on_update: 'NO ACTION',
            on_delete: 'CASCADE'
          }
        ]
      }
    });

    const newDef: TableDefinition = {
      name: 'parent',
      columns: [
        {
          name: 'id',
          originalName: 'id',
          type: 'INTEGER',
          nullable: false,
          isPrimaryKey: true,
          isAutoIncrement: false,
          isUnique: false
        },
        {
          name: 'name',
          originalName: 'name',
          type: 'TEXT',
          nullable: true,
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false
        },
        {
          name: 'note',
          type: 'TEXT',
          nullable: true,
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false
        }
      ],
      indexes: []
    };

    await adapter.editTable('prod-db', 'parent', newDef);

    expect(executedWrites).toHaveLength(1);
    expect(executedWrites[0].db).toBe('prod-db');
    expect(executedWrites[0].sql).toContain('ALTER TABLE "parent" ADD COLUMN "note" TEXT');
    expect(executedWrites[0].sql).not.toContain('DROP TABLE');
  });

  it('refuses a rebuild when another table references it with ON DELETE CASCADE / SET NULL / SET DEFAULT', async () => {
    const adapter = new D1Adapter();
    const { executedWrites } = attachMockExecute(adapter, {
      master: [
        {
          type: 'table',
          name: 'parent',
          tbl_name: 'parent',
          sql: "CREATE TABLE parent (id INTEGER PRIMARY KEY, a TEXT DEFAULT '1')"
        },
        {
          type: 'table',
          name: 'orders',
          tbl_name: 'orders',
          sql: 'CREATE TABLE orders (id INT PRIMARY KEY, pid INT REFERENCES parent(id) ON DELETE CASCADE)'
        },
        {
          type: 'table',
          name: 'logs',
          tbl_name: 'logs',
          sql: 'CREATE TABLE logs (id INT PRIMARY KEY, pid INT REFERENCES parent(id) ON DELETE SET NULL)'
        }
      ],
      tableInfo: {
        parent: [
          { cid: 0, name: 'id', type: 'INTEGER', notnull: 0, dflt_value: null, pk: 1, hidden: 0 },
          { cid: 1, name: 'a', type: 'TEXT', notnull: 0, dflt_value: "'1'", pk: 0, hidden: 0 }
        ]
      },
      foreignKeys: {
        parent: [],
        orders: [
          {
            id: 0,
            seq: 0,
            table: 'parent',
            from: 'pid',
            to: 'id',
            on_update: 'NO ACTION',
            on_delete: 'CASCADE'
          }
        ],
        logs: [
          {
            id: 0,
            seq: 0,
            table: 'parent',
            from: 'pid',
            to: 'id',
            on_update: 'NO ACTION',
            on_delete: 'SET NULL'
          }
        ]
      }
    });

    // Changing default forces a rebuild
    const newDef: TableDefinition = {
      name: 'parent',
      columns: [
        {
          name: 'id',
          originalName: 'id',
          type: 'INTEGER',
          nullable: false,
          isPrimaryKey: true,
          isAutoIncrement: false,
          isUnique: false
        },
        {
          name: 'a',
          originalName: 'a',
          type: 'TEXT',
          nullable: true,
          defaultValue: "'2'",
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false
        }
      ],
      indexes: []
    };

    await expect(adapter.editTable('prod-db', 'parent', newDef)).rejects.toThrow(
      /"orders".*"logs"/
    );
    expect(executedWrites).toHaveLength(0);
  });

  it('refuses a rebuild when a self-referencing table has ON DELETE CASCADE', async () => {
    const adapter = new D1Adapter();
    const { executedWrites } = attachMockExecute(adapter, {
      master: [
        {
          type: 'table',
          name: 'nodes',
          tbl_name: 'nodes',
          sql: 'CREATE TABLE nodes (id INTEGER PRIMARY KEY, pid INT REFERENCES nodes(id) ON DELETE CASCADE, label TEXT)'
        }
      ],
      tableInfo: {
        nodes: [
          { cid: 0, name: 'id', type: 'INTEGER', notnull: 0, dflt_value: null, pk: 1, hidden: 0 },
          { cid: 1, name: 'pid', type: 'INT', notnull: 0, dflt_value: null, pk: 0, hidden: 0 },
          { cid: 2, name: 'label', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0, hidden: 0 }
        ]
      },
      foreignKeys: {
        nodes: [
          {
            id: 0,
            seq: 0,
            table: 'nodes',
            from: 'pid',
            to: 'id',
            on_update: 'NO ACTION',
            on_delete: 'CASCADE'
          }
        ]
      }
    });

    const newDef: TableDefinition = {
      name: 'nodes',
      columns: [
        {
          name: 'id',
          originalName: 'id',
          type: 'INTEGER',
          nullable: false,
          isPrimaryKey: true,
          isAutoIncrement: false,
          isUnique: false
        },
        {
          name: 'label',
          originalName: 'label',
          type: 'TEXT',
          nullable: true,
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false
        },
        {
          name: 'pid',
          originalName: 'pid',
          type: 'INT',
          nullable: true,
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false
        }
      ],
      indexes: [],
      foreignKeys: [
        {
          name: 'fk_nodes_0',
          columns: ['pid'],
          referencedTable: 'nodes',
          referencedColumns: ['id'],
          onUpdate: 'NO ACTION',
          onDelete: 'CASCADE'
        }
      ]
    };

    await expect(adapter.editTable('prod-db', 'nodes', newDef)).rejects.toThrow(/"nodes"/);
    expect(executedWrites).toHaveLength(0);
  });

  it('preserves untouched clauses and sqlite_sequence when rebuilding a safe table on D1', async () => {
    const adapter = new D1Adapter();
    const { executedWrites } = attachMockExecute(adapter, {
      master: [
        {
          type: 'table',
          name: 'items',
          tbl_name: 'items',
          sql: "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, flex, code TEXT UNIQUE ON CONFLICT IGNORE, note TEXT DEFAULT 'a')"
        },
        {
          type: 'table',
          name: 'sqlite_sequence',
          tbl_name: 'sqlite_sequence',
          sql: 'CREATE TABLE sqlite_sequence(name,seq)'
        }
      ],
      tableInfo: {
        items: [
          { cid: 0, name: 'id', type: 'INTEGER', notnull: 0, dflt_value: null, pk: 1, hidden: 0 },
          { cid: 1, name: 'flex', type: '', notnull: 0, dflt_value: null, pk: 0, hidden: 0 },
          { cid: 2, name: 'code', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0, hidden: 0 },
          { cid: 3, name: 'note', type: 'TEXT', notnull: 0, dflt_value: "'a'", pk: 0, hidden: 0 }
        ]
      },
      foreignKeys: { items: [] },
      sequence: { items: 500 }
    });

    const newDef: TableDefinition = {
      name: 'items',
      columns: [
        {
          name: 'id',
          originalName: 'id',
          type: 'INTEGER',
          nullable: true,
          isPrimaryKey: true,
          isAutoIncrement: true,
          isUnique: true
        },
        {
          name: 'flex',
          originalName: 'flex',
          type: '',
          nullable: true,
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false
        },
        {
          name: 'code',
          originalName: 'code',
          type: 'TEXT',
          nullable: true,
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: true
        },
        {
          name: 'note',
          originalName: 'note',
          type: 'TEXT',
          nullable: true,
          defaultValue: "'b'",
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false
        }
      ],
      indexes: []
    };

    await adapter.editTable('prod-db', 'items', newDef);

    expect(executedWrites).toHaveLength(1);
    const script = executedWrites[0].sql;
    expect(script).toContain('flex,');
    expect(script).toContain('code TEXT UNIQUE ON CONFLICT IGNORE');
    expect(script).toContain("note TEXT DEFAULT 'b'");
    expect(script).toContain('PRAGMA legacy_alter_table = ON');
    expect(script).toContain('PRAGMA legacy_alter_table = OFF');
    expect(script).toContain('500');
  });
});
