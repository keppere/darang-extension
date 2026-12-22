import { describe, expect, it } from 'vitest';
import type { ColumnDefinition, TableDefinition } from '@shared/types/query.types';
import { buildDuckdbCreateStatements, duckdbTypeText, planDuckdbEdit } from './duckdbTableDdl';

const col = (
  name: string,
  type: string,
  extra: Partial<ColumnDefinition> = {}
): ColumnDefinition => ({
  name,
  type,
  nullable: true,
  isPrimaryKey: false,
  isAutoIncrement: false,
  isUnique: false,
  ...extra
});

describe('duckdbTableDdl - foreign keys (DUCK-17)', () => {
  it('normalises unsupported actions like CASCADE, SET NULL, SET DEFAULT to NO ACTION', () => {
    const def: TableDefinition = {
      name: 'child',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false }),
        col('pid', 'INTEGER')
      ],
      indexes: [],
      foreignKeys: [
        {
          name: 'fk_child_pid',
          columns: ['pid'],
          referencedTable: 'parent',
          referencedColumns: ['id'],
          onDelete: 'CASCADE',
          onUpdate: 'CASCADE'
        }
      ]
    };

    const stmts = buildDuckdbCreateStatements(def);
    const sql = stmts[0];
    // DuckDB rejects CASCADE: it should NOT emit ON DELETE CASCADE or ON UPDATE CASCADE
    expect(sql).not.toContain('CASCADE');
    expect(sql).toContain(
      'CONSTRAINT "fk_child_pid" FOREIGN KEY ("pid") REFERENCES "parent" ("id")'
    );
  });

  it('keeps supported actions like RESTRICT', () => {
    const def: TableDefinition = {
      name: 'child',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false }),
        col('pid', 'INTEGER')
      ],
      indexes: [],
      foreignKeys: [
        {
          name: 'fk_child_pid',
          columns: ['pid'],
          referencedTable: 'parent',
          referencedColumns: ['id'],
          onDelete: 'RESTRICT',
          onUpdate: 'RESTRICT'
        }
      ]
    };

    const stmts = buildDuckdbCreateStatements(def);
    const sql = stmts[0];
    expect(sql).toContain('ON DELETE RESTRICT');
    expect(sql).toContain('ON UPDATE RESTRICT');
  });
});

describe('duckdbTableDdl - ENUM rebuild and types', () => {
  it('preserves inline ENUM members on rebuild', () => {
    const initial: TableDefinition = {
      name: 'customers',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false }),
        col('mood', "ENUM('sad', 'ok', 'happy')"),
        col('note', 'VARCHAR')
      ],
      indexes: []
    };

    // Rename column note -> remarks (forces rebuild)
    const def: TableDefinition = {
      name: 'customers',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false, originalName: 'id' }),
        col('mood', "ENUM('sad', 'ok', 'happy')", { originalName: 'mood' }),
        col('remarks', 'VARCHAR', { originalName: 'note' })
      ],
      indexes: []
    };

    const plan = planDuckdbEdit(def, initial);
    expect(plan.strategy).toBe('rebuild');
    const createStmt = plan.statements.find(s => s.startsWith('CREATE TABLE "customers"'));
    expect(createStmt).toBeDefined();
    expect(createStmt).toContain("\"mood\" ENUM('sad', 'ok', 'happy')");
    expect(createStmt).not.toContain('"mood" ENUM,');
    expect(createStmt).not.toContain('"mood" ENUM ');

    // The copy step should copy "mood" without an invalid bare CAST(... AS ENUM)
    const copyStmt = plan.statements.find(s => s.includes('__darang_tmp_customers'));
    expect(copyStmt).not.toContain('AS ENUM)');
  });

  it('preserves quotes inside ENUM members', () => {
    const def: TableDefinition = {
      name: 't',
      columns: [col('val', "ENUM('it''s', 'foo, bar')")],
      indexes: []
    };
    expect(duckdbTypeText(def.columns[0])).toBe("ENUM('it''s', 'foo, bar')");
    const stmts = buildDuckdbCreateStatements(def);
    expect(stmts[0]).toContain("\"val\" ENUM('it''s', 'foo, bar')");
  });

  it('preserves named enum types on rebuild', () => {
    const initial: TableDefinition = {
      name: 'customers',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false }),
        col('mood', 'mood_type'),
        col('note', 'VARCHAR')
      ],
      indexes: []
    };

    const def: TableDefinition = {
      name: 'customers',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false, originalName: 'id' }),
        col('mood', 'mood_type', { originalName: 'mood' }),
        col('remarks', 'VARCHAR', { originalName: 'note' })
      ],
      indexes: []
    };

    const plan = planDuckdbEdit(def, initial);
    expect(plan.strategy).toBe('rebuild');
    const createStmt = plan.statements.find(s => s.startsWith('CREATE TABLE "customers"'));
    expect(createStmt).toContain('"mood" mood_type');
  });
});

describe('duckdbTableDdl - NOT NULL with default (B round 2)', () => {
  it('uses COALESCE(old_col, <default>) when setting NOT NULL together with a default', () => {
    const initial: TableDefinition = {
      name: 'customers',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false }),
        col('name', 'VARCHAR', { nullable: true })
      ],
      indexes: []
    };

    // Change name to NOT NULL with default 'Unknown'
    const def: TableDefinition = {
      name: 'customers',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false, originalName: 'id' }),
        col('name', 'VARCHAR', {
          nullable: false,
          defaultValue: "'Unknown'",
          originalName: 'name'
        })
      ],
      indexes: []
    };

    const plan = planDuckdbEdit(def, initial);
    expect(plan.strategy).toBe('rebuild');
    const tmpStmt = plan.statements.find(s =>
      s.startsWith('CREATE TABLE "__darang_tmp_customers"')
    );
    expect(tmpStmt).toBeDefined();
    expect(tmpStmt).toContain('COALESCE("name", \'Unknown\') AS "name"');
  });

  it('does NOT use COALESCE when setting NOT NULL without a default', () => {
    const initial: TableDefinition = {
      name: 'customers',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false }),
        col('name', 'VARCHAR', { nullable: true })
      ],
      indexes: []
    };

    // Change name to NOT NULL without default
    const def: TableDefinition = {
      name: 'customers',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false, originalName: 'id' }),
        col('name', 'VARCHAR', {
          nullable: false,
          originalName: 'name'
        })
      ],
      indexes: []
    };

    const plan = planDuckdbEdit(def, initial);
    expect(plan.strategy).toBe('rebuild');
    const tmpStmt = plan.statements.find(s =>
      s.startsWith('CREATE TABLE "__darang_tmp_customers"')
    );
    expect(tmpStmt).toBeDefined();
    expect(tmpStmt).not.toContain('COALESCE');
    expect(tmpStmt).toContain('"name" AS "name"');
  });

  it('does NOT use COALESCE on columns that were already NOT NULL', () => {
    const initial: TableDefinition = {
      name: 'customers',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false }),
        col('name', 'VARCHAR', { nullable: false, defaultValue: "'Unknown'" }),
        col('note', 'VARCHAR')
      ],
      indexes: []
    };

    // Rename note -> remarks, name unchanged
    const def: TableDefinition = {
      name: 'customers',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false, originalName: 'id' }),
        col('name', 'VARCHAR', {
          nullable: false,
          defaultValue: "'Unknown'",
          originalName: 'name'
        }),
        col('remarks', 'VARCHAR', { originalName: 'note' })
      ],
      indexes: []
    };

    const plan = planDuckdbEdit(def, initial);
    expect(plan.strategy).toBe('rebuild');
    const tmpStmt = plan.statements.find(s =>
      s.startsWith('CREATE TABLE "__darang_tmp_customers"')
    );
    expect(tmpStmt).toBeDefined();
    expect(tmpStmt).not.toContain('COALESCE');
  });
});

describe('duckdbTableDdl - array sizes survive the editor round trip (UAT #263)', () => {
  it('writes a fixed-size ARRAY back with its size and a LIST as a LIST', () => {
    expect(duckdbTypeText(col('fixed', 'INTEGER[3]'))).toBe('INTEGER[3]');
    expect(duckdbTypeText(col('nested', 'INTEGER[3][2]'))).toBe('INTEGER[3][2]');
    expect(duckdbTypeText(col('flex', 'INTEGER', { isArray: true }))).toBe('INTEGER[]');
  });

  it('does not see an unchanged fixed-size ARRAY column as an edit', () => {
    const def: TableDefinition = {
      name: 't',
      columns: [
        col('id', 'INTEGER', { isPrimaryKey: true, nullable: false }),
        col('fixed', 'INTEGER[3]')
      ],
      indexes: [],
      foreignKeys: []
    };
    const edited: TableDefinition = {
      ...def,
      columns: def.columns.map(c => ({ ...c, originalName: c.name }))
    };
    const plan = planDuckdbEdit(edited, def, { catalog: 'memory', schema: 'main' });
    expect(plan.statements).toEqual([]);
  });
});
