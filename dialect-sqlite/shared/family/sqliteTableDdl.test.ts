import { describe, expect, it } from 'vitest';
import type { ColumnDefinition, TableDefinition } from '@shared/types/query.types';
import {
  formatSqliteDefault,
  injectSchemaQualifier,
  isSqliteConstantDefault,
  quoteSqliteIdent,
  rewriteIndexSql,
  scanSqliteTokens,
  unquoteSqliteIdent
} from './sqliteTokens';
import { parseCreateTableDdl, parseTableCheckConstraints } from './sqliteTableDdlParser';
import { createSqliteTableStatements, planSqliteTableEdit } from './sqliteTableDdl';
import { buildSQLitePreviewSQL } from './sqliteSqlBuilder';

const col = (name: string, over: Partial<ColumnDefinition> = {}): ColumnDefinition => ({
  name,
  originalName: name,
  type: 'TEXT',
  nullable: true,
  isPrimaryKey: false,
  isAutoIncrement: false,
  isUnique: false,
  ...over
});

describe('sqliteTokens', () => {
  it('scans quotes, backticks, brackets, comments, blobs and emoji', () => {
    const sql = `CREATE TABLE "a""b" (\`c\`\`d\` TEXT, [e f] INT, "👜" BLOB DEFAULT X'01', /* c */ -- line\n x)`;
    const toks = scanSqliteTokens(sql).filter(t => t.kind !== 'ws' && t.kind !== 'comment');
    const idents = toks.filter(t => t.kind === 'ident').map(t => unquoteSqliteIdent(t.value));
    expect(idents).toEqual(['a"b', 'c`d', 'e f', '👜']);
    expect(quoteSqliteIdent('a"b')).toBe('"a""b"');
  });

  it('formats defaults, parenthesizing expressions and keeping literals bare', () => {
    expect(formatSqliteDefault("'hi'")).toBe("'hi'");
    expect(formatSqliteDefault('-42')).toBe('-42');
    expect(formatSqliteDefault('CURRENT_TIMESTAMP')).toBe('CURRENT_TIMESTAMP');
    expect(formatSqliteDefault("(datetime('now'))")).toBe("(datetime('now'))");
    expect(formatSqliteDefault("datetime('now')")).toBe("(datetime('now'))");
    expect(formatSqliteDefault('1 + 2')).toBe('(1 + 2)');

    expect(isSqliteConstantDefault("'hi'")).toBe(true);
    expect(isSqliteConstantDefault('-42')).toBe(true);
    expect(isSqliteConstantDefault('NULL')).toBe(true);
    expect(isSqliteConstantDefault('CURRENT_TIMESTAMP')).toBe(false);
    expect(isSqliteConstantDefault("(datetime('now'))")).toBe(false);
  });

  it('injects schema qualifiers and rewrites index SQL without touching COLLATE or keywords', () => {
    const sql = `CREATE UNIQUE INDEX "ix 1" ON "t" ("desc" COLLATE NOCASE DESC, lower(a)) WHERE "desc" IS NOT NULL`;
    const rewritten = rewriteIndexSql(sql, {
      newTable: 't2',
      columnRenames: new Map([
        ['desc', 'desc2'],
        ['a', 'a2']
      ]),
      schema: 'aux'
    });
    expect(rewritten).toBe(
      `CREATE UNIQUE INDEX "aux"."ix 1" ON "t2" ("desc2" COLLATE NOCASE DESC, lower("a2")) WHERE "desc2" IS NOT NULL`
    );
    expect(
      injectSchemaQualifier(
        'CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END',
        'trigger',
        'aux'
      )
    ).toBe('CREATE TRIGGER "aux".tr AFTER INSERT ON t BEGIN SELECT 1; END');
  });
});

describe('parseCreateTableDdl & parseTableCheckConstraints', () => {
  it('parses typeless columns, two-word types, quoted keyword columns, inline/table constraints', () => {
    const sql = `CREATE TABLE "t" (
      id INTEGER PRIMARY KEY ON CONFLICT REPLACE AUTOINCREMENT,
      flex,
      ratio DOUBLE PRECISION DEFAULT (1 + 2),
      "check" INT NOT NULL ON CONFLICT ABORT CHECK ("check" > 0),
      pid INT REFERENCES p(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT "k 1" CHECK (/* note */ ratio <> '(a, b)'),
      UNIQUE (flex, ratio) ON CONFLICT IGNORE
    ) WITHOUT ROWID, STRICT`;

    const parsed = parseCreateTableDdl(sql)!;
    expect(parsed.columns.map(c => c.name)).toEqual(['id', 'flex', 'ratio', 'check', 'pid']);
    expect(parsed.columns[1].typeRaw).toBe('');
    expect(parsed.columns[2].typeRaw).toBe('DOUBLE PRECISION');
    expect(parsed.columns[2].defaultValue).toBe('(1 + 2)');
    expect(parsed.columns[3].name).toBe('check');
    expect(parsed.columns[4].clauses.find(c => c.kind === 'references')?.fk?.deferrableClause).toBe(
      'DEFERRABLE INITIALLY DEFERRED'
    );
    expect(parsed.withoutRowid).toBe(true);
    expect(parsed.strict).toBe(true);

    expect(parseTableCheckConstraints(sql)).toEqual([
      { name: 'k 1', expression: "/* note */ ratio <> '(a, b)'", enforced: true }
    ]);
  });
});

describe('planSqliteTableEdit', () => {
  it('returns noop when nothing changed', () => {
    const def: TableDefinition = {
      name: 't',
      columns: [col('id', { type: 'INTEGER', isPrimaryKey: true })],
      indexes: []
    };
    expect(planSqliteTableEdit(def, def)).toEqual({ kind: 'noop', statements: [] });
  });

  it('uses native ALTER TABLE for RENAME TO, RENAME COLUMN, ADD COLUMN, DROP COLUMN, and indexes', () => {
    const oldDef: TableDefinition = {
      name: 't',
      columns: [
        col('id', { type: 'INTEGER', isPrimaryKey: true, nullable: false }),
        col('a'),
        col('b'),
        col('drop_me')
      ],
      indexes: [
        {
          name: 'ix_drop',
          columns: ['drop_me'],
          unique: false,
          indexType: 'BTREE',
          isPrimary: false
        }
      ]
    };
    const newDef: TableDefinition = {
      name: 't2',
      columns: [
        col('id', { type: 'INTEGER', isPrimaryKey: true, nullable: false }),
        col('b', { originalName: 'a' }),
        col('a', { originalName: 'b' }),
        col('added', { nullable: false, defaultValue: "'ok'" })
      ],
      indexes: [
        {
          name: 'ix_drop',
          columns: ['drop_me'],
          unique: false,
          indexType: 'BTREE',
          isPrimary: false
        },
        { name: 'ix_added', columns: ['added'], unique: true, indexType: 'BTREE', isPrimary: false }
      ]
    };

    const plan = planSqliteTableEdit(newDef, oldDef);
    expect(plan.kind).toBe('alter');
    if (plan.kind === 'alter') {
      expect(plan.statements).toContain('DROP INDEX "ix_drop"');
      expect(plan.statements).toContain('ALTER TABLE "t" DROP COLUMN "drop_me"');
      expect(plan.statements).toContain(
        `ALTER TABLE "t" ADD COLUMN "added" TEXT NOT NULL DEFAULT 'ok'`
      );
      expect(plan.statements).toContain('ALTER TABLE "t" RENAME TO "t2"');
      expect(plan.statements).toContain('CREATE UNIQUE INDEX "ix_added" ON "t2" ("added")');
    }
  });

  it('falls back to rebuild when ADD COLUMN violates SQLite limits', () => {
    const base: TableDefinition = {
      name: 't',
      columns: [col('id', { type: 'INTEGER', isPrimaryKey: true, nullable: false })],
      indexes: []
    };

    const invalidAdds: ColumnDefinition[] = [
      col('u', { isUnique: true }),
      col('nn_no_def', { nullable: false }),
      col('nn_null_def', { nullable: false, defaultValue: 'NULL' }),
      col('expr_def', { defaultValue: "(datetime('now'))" }),
      col('ts_def', { defaultValue: 'CURRENT_TIMESTAMP' }),
      col('stored_gen', {
        isGenerated: true,
        generationExpression: 'id + 1',
        generationType: 'STORED'
      })
    ];

    for (const c of invalidAdds) {
      const plan = planSqliteTableEdit({ ...base, columns: [...base.columns, c] }, base);
      expect(plan.kind, c.name).toBe('rebuild');
    }

    // VIRTUAL generated column IS allowed by ALTER TABLE ADD COLUMN
    const virtualPlan = planSqliteTableEdit(
      {
        ...base,
        columns: [
          ...base.columns,
          col('v_gen', {
            isGenerated: true,
            generationExpression: 'id + 1',
            generationType: 'VIRTUAL'
          })
        ]
      },
      base
    );
    expect(virtualPlan.kind).toBe('alter');
  });

  it('preserves untouched columns, table constraints, PK order, and sequence on rebuild', () => {
    const createSql = `CREATE TABLE t (
      a INT NOT NULL,
      b INT NOT NULL,
      flex,
      val INT DEFAULT 1 CHECK (val > 0),
      CONSTRAINT "u 1" UNIQUE (flex),
      PRIMARY KEY (b, a)
    )`;
    const oldDef: TableDefinition = {
      name: 't',
      columns: [
        col('a', { type: 'INT', nullable: false, isPrimaryKey: true }),
        col('b', { type: 'INT', nullable: false, isPrimaryKey: true }),
        col('flex', { type: '' }),
        col('val', { type: 'INT', defaultValue: '1' })
      ],
      indexes: [],
      tableOptions: createSql
    };
    const newDef: TableDefinition = {
      ...oldDef,
      columns: oldDef.columns.map(c => (c.name === 'val' ? { ...c, defaultValue: '2' } : c))
    };

    const plan = planSqliteTableEdit(newDef, oldDef, {
      createTableSql: createSql,
      tempTableName: '__tmp'
    });
    expect(plan.kind).toBe('rebuild');
    if (plan.kind === 'rebuild') {
      expect(plan.createTempStatement).toContain('flex,');
      expect(plan.createTempStatement).toContain('val INT DEFAULT 2 CHECK (val > 0)');
      expect(plan.createTempStatement).toContain('CONSTRAINT "u 1" UNIQUE (flex)');
      expect(plan.createTempStatement).toContain('PRIMARY KEY (b, a)');
    }

    const preview = buildSQLitePreviewSQL(newDef, 'edit', oldDef);
    expect(preview).toContain('PRAGMA foreign_keys = OFF;');
    expect(preview).toContain('PRAGMA legacy_alter_table = ON;');
    expect(preview).toContain('PRIMARY KEY (b, a)');
    expect(preview).toContain('CONSTRAINT "u 1" UNIQUE (flex)');
  });

  it('createSqliteTableStatements preserves typeless columns and expression defaults', () => {
    const stmts = createSqliteTableStatements({
      name: 't',
      columns: [
        col('id', { type: 'INTEGER', isPrimaryKey: true, nullable: false }),
        col('flex', { type: '' }),
        col('ts', { type: 'TEXT', defaultValue: "datetime('now')" })
      ],
      indexes: [],
      checks: [{ name: '', expression: 'id > 0', enforced: true }]
    });
    expect(stmts[0]).toContain('"flex",');
    expect(stmts[0]).toContain(`"ts" TEXT DEFAULT (datetime('now'))`);
    expect(stmts[0]).toContain('CHECK (id > 0)');
    expect(stmts[0]).not.toContain('CONSTRAINT ""');
  });
});
