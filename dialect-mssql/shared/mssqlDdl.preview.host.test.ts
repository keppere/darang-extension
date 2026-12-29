import { describe, it, expect } from 'vitest';
import { buildMssqlPreviewSQL, indexIsDefinable } from './mssqlDdl';
import { buildPreviewSQL } from '@core/sql/previewSql';
import type { TableDefinition, ColumnDefinition, IndexDefinition } from '@shared/types/query.types';

function col(name: string, type: string, opts: Partial<ColumnDefinition> = {}): ColumnDefinition {
  return {
    name,
    type,
    nullable: opts.nullable ?? true,
    isPrimaryKey: opts.isPrimaryKey ?? false,
    isAutoIncrement: opts.isAutoIncrement ?? false,
    isUnique: opts.isUnique ?? false,
    ...opts
  };
}

describe('mssqlDdl preview', () => {
  describe('create mode', () => {
    it('creates table with IDENTITY PK, defaults, checks, FKs, and indexes', () => {
      const def: TableDefinition = {
        name: 'orders',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true, isAutoIncrement: true }),
          col('customer_id', 'INT', { nullable: false }),
          col('status', 'NVARCHAR', { length: '50', nullable: false, defaultValue: 'pending' }),
          col('total', 'DECIMAL', { length: '18,2', nullable: false, defaultValue: '0' }),
          col('created_at', 'DATETIME2', {
            length: '7',
            nullable: false,
            defaultValue: 'GETDATE()'
          })
        ],
        indexes: [
          {
            name: 'IX_orders_customer_status',
            columns: ['customer_id'],
            unique: false,
            indexType: 'NONCLUSTERED',
            isPrimary: false,
            includeColumns: ['status', 'total'],
            predicate: "[status] <> N'cancelled'"
          }
        ],
        foreignKeys: [
          {
            name: 'FK_orders_customers',
            columns: ['customer_id'],
            referencedTable: 'customers',
            referencedColumns: ['id'],
            onDelete: 'CASCADE',
            onUpdate: 'NO ACTION'
          }
        ],
        checks: [
          {
            name: 'CK_orders_total_positive',
            expression: '[total] >= 0',
            enforced: true
          }
        ],
        comment: 'Orders master table'
      };

      const sql = buildMssqlPreviewSQL(def, 'create', undefined, 'dbo');
      expect(sql).toContain('CREATE TABLE [dbo].[orders] (');
      expect(sql).toContain('[id] INT IDENTITY(1,1) NOT NULL');
      expect(sql).toContain(
        "[status] NVARCHAR(50) NOT NULL CONSTRAINT [DF_orders_status] DEFAULT ('pending')"
      );
      expect(sql).toContain(
        '[total] DECIMAL(18,2) NOT NULL CONSTRAINT [DF_orders_total] DEFAULT (0)'
      );
      expect(sql).toContain(
        '[created_at] DATETIME2(7) NOT NULL CONSTRAINT [DF_orders_created_at] DEFAULT (GETDATE())'
      );
      expect(sql).toContain('CONSTRAINT [PK_orders] PRIMARY KEY ([id])');
      expect(sql).toContain(
        'CONSTRAINT [FK_orders_customers] FOREIGN KEY ([customer_id]) REFERENCES [dbo].[customers] ([id]) ON DELETE CASCADE'
      );
      expect(sql).toContain('CONSTRAINT [CK_orders_total_positive] CHECK ([total] >= 0)');
      expect(sql).toContain(
        "CREATE NONCLUSTERED INDEX [IX_orders_customer_status] ON [dbo].[orders] ([customer_id]) INCLUDE ([status], [total]) WHERE [status] <> N'cancelled';"
      );
      expect(sql).toContain(
        "EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'Orders master table'"
      );
    });

    it('forces NOT NULL on primary key columns even if nullable was true', () => {
      const def: TableDefinition = {
        name: 'items',
        columns: [col('id', 'INT', { nullable: true, isPrimaryKey: true })],
        indexes: []
      };

      const sql = buildMssqlPreviewSQL(def, 'create', undefined, 'dbo');
      expect(sql).toContain('[id] INT NOT NULL');
      expect(sql).not.toContain('[id] INT NULL');
    });

    it('creates computed columns with PERSISTED when STORED', () => {
      const def: TableDefinition = {
        name: 'products',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('price', 'DECIMAL', { length: '10,2', nullable: false }),
          col('tax', 'DECIMAL', { length: '10,2', nullable: false }),
          col('total_price', 'DECIMAL', {
            nullable: true,
            isGenerated: true,
            generationExpression: '[price] + [tax]',
            generationType: 'STORED'
          })
        ],
        indexes: []
      };

      const sql = buildMssqlPreviewSQL(def, 'create', undefined, 'dbo');
      expect(sql).toContain('[total_price] AS ([price] + [tax]) PERSISTED');
    });

    it('handles clustered and nonclustered columnstore indexes', () => {
      const def: TableDefinition = {
        name: 'events',
        columns: [
          col('event_id', 'BIGINT', { nullable: false, isPrimaryKey: true }),
          col('payload', 'NVARCHAR', { length: 'MAX' })
        ],
        indexes: [
          {
            name: 'CCI_events',
            columns: [],
            unique: false,
            indexType: 'CLUSTERED COLUMNSTORE',
            isPrimary: false
          }
        ]
      };

      const sql = buildMssqlPreviewSQL(def, 'create', undefined, 'dbo');
      expect(sql).toContain('CREATE CLUSTERED COLUMNSTORE INDEX [CCI_events] ON [dbo].[events];');
    });
  });

  describe('edit mode', () => {
    const initialDef: TableDefinition = {
      name: 'users',
      columns: [
        col('id', 'INT', { nullable: false, isPrimaryKey: true }),
        col('email', 'VARCHAR', { length: '100', nullable: false }),
        col('status', 'VARCHAR', { length: '20', nullable: false, defaultValue: 'active' }),
        col('legacy_data', 'NVARCHAR', { length: 'MAX', nullable: true, defaultValue: 'none' })
      ],
      indexes: [
        {
          name: 'IX_users_email',
          columns: ['email'],
          unique: true,
          indexType: 'NONCLUSTERED',
          isPrimary: false
        },
        {
          name: 'IX_users_legacy',
          columns: ['legacy_data'],
          unique: false,
          indexType: 'NONCLUSTERED',
          isPrimary: false
        }
      ]
    };

    it('keeps a nonclustered columnstore index when an unrelated column is added', () => {
      // The catalog lists a nonclustered columnstore index's columns as INCLUDED columns with no key
      // columns; an editor that only counts key columns saw the index as removed and dropped it.
      const withNcci: TableDefinition = {
        ...initialDef,
        indexes: [
          ...(initialDef.indexes ?? []),
          {
            name: 'NCCI_users',
            columns: [],
            includeColumns: ['email', 'status'],
            unique: false,
            indexType: 'NONCLUSTERED COLUMNSTORE',
            isPrimary: false
          }
        ]
      };
      const updatedDef: TableDefinition = {
        ...withNcci,
        columns: [...withNcci.columns, col('role', 'NVARCHAR', { length: '50', nullable: true })]
      };

      const sql = buildMssqlPreviewSQL(updatedDef, 'edit', withNcci, 'dbo');
      expect(sql).toContain('ADD [role] NVARCHAR(50) NULL');
      expect(sql).not.toContain('NCCI_users');
      // and a pristine editor shows no change at all
      expect(buildMssqlPreviewSQL(withNcci, 'edit', withNcci, 'dbo')).toMatch(
        /No (pending )?changes/i
      );
    });

    it('creates a nonclustered columnstore index from its column list', () => {
      const def: TableDefinition = {
        name: 'events',
        columns: [col('id', 'INT', { nullable: false, isPrimaryKey: true }), col('a', 'INT')],
        indexes: [
          {
            name: 'NCCI_events',
            columns: [],
            includeColumns: ['a'],
            unique: false,
            indexType: 'NONCLUSTERED COLUMNSTORE',
            isPrimary: false
          }
        ]
      };
      expect(buildMssqlPreviewSQL(def, 'create')).toContain(
        'CREATE NONCLUSTERED COLUMNSTORE INDEX [NCCI_events] ON [dbo].[events] ([a]);'
      );
    });

    it('qualifies edit statements with the schema the editor was opened on', () => {
      const updatedDef: TableDefinition = {
        ...initialDef,
        columns: [...initialDef.columns, col('role', 'NVARCHAR', { length: '50' })]
      };
      expect(buildMssqlPreviewSQL(updatedDef, 'edit', initialDef, 'safe')).toContain(
        'ALTER TABLE [safe].[users] ADD'
      );
      expect(buildPreviewSQL(updatedDef, 'edit', initialDef, 'mssql', 'safe')).toContain(
        'ALTER TABLE [safe].[users] ADD'
      );
    });

    it('restates COLLATE when a string column is altered, so the collation is not reset to the database default', () => {
      const collated: TableDefinition = {
        name: 'collated',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('cs_col', 'VARCHAR', { length: '40', collation: 'Latin1_General_100_CS_AS' }),
          col('bin_col', 'NVARCHAR', { length: '40', collation: 'Latin1_General_BIN2' }),
          col('n', 'INT')
        ],
        indexes: []
      };
      const widened: TableDefinition = {
        ...collated,
        columns: [
          collated.columns[0],
          { ...collated.columns[1], length: '80' },
          { ...collated.columns[2], length: '80' },
          { ...collated.columns[3], type: 'BIGINT' }
        ]
      };
      const sql = buildMssqlPreviewSQL(widened, 'edit', collated, 'dbo');
      expect(sql).toContain(
        'ALTER COLUMN [cs_col] VARCHAR(80) COLLATE Latin1_General_100_CS_AS NULL;'
      );
      expect(sql).toContain(
        'ALTER COLUMN [bin_col] NVARCHAR(80) COLLATE Latin1_General_BIN2 NULL;'
      );
      // a non-string column never gets a COLLATE clause
      expect(sql).toContain('ALTER COLUMN [n] BIGINT NULL;');
    });

    it('treats a collation change on its own as a change to apply', () => {
      const before: TableDefinition = {
        name: 't',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('s', 'VARCHAR', { length: '20', collation: 'Latin1_General_CI_AS' })
        ],
        indexes: []
      };
      const after: TableDefinition = {
        ...before,
        columns: [before.columns[0], { ...before.columns[1], collation: 'Latin1_General_CS_AS' }]
      };
      expect(buildMssqlPreviewSQL(after, 'edit', before, 'dbo')).toContain(
        'ALTER COLUMN [s] VARCHAR(20) COLLATE Latin1_General_CS_AS NULL;'
      );
    });

    it('drops the table and column comments when the editor clears them (it sends undefined)', () => {
      const before: TableDefinition = {
        name: 'users',
        comment: 'Updated table comment',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('email', 'VARCHAR', { length: '100', comment: 'Updated column comment' })
        ],
        indexes: []
      };
      const cleared: TableDefinition = {
        ...before,
        comment: undefined,
        columns: [before.columns[0], { ...before.columns[1], comment: undefined }]
      };
      const sql = buildMssqlPreviewSQL(cleared, 'edit', before, 'dbo');
      expect(sql).toContain("sp_dropextendedproperty @name=N'MS_Description'");
      expect(sql).toContain("@level1name=N'users';");
      expect(sql).toContain("@level2type=N'COLUMN', @level2name=N'email';");
      // and an untouched comment emits nothing
      expect(buildMssqlPreviewSQL(before, 'edit', before, 'dbo')).toMatch(/No (pending )?changes/i);
    });

    it('escapes ] as ]] inside the bracketed sp_rename arguments (names that contain a bracket)', () => {
      const odd: TableDefinition = {
        name: 'weird table ]x',
        schema: 'odd schema ]name',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('col with space', 'INT')
        ],
        indexes: []
      };
      const renamed: TableDefinition = {
        ...odd,
        name: 'weird table ]x2',
        columns: [
          odd.columns[0],
          { ...odd.columns[1], name: 'renamed ]col', originalName: 'col with space' }
        ]
      };
      const sql = buildMssqlPreviewSQL(renamed, 'edit', odd, 'odd schema ]name');
      expect(sql).toContain(
        "EXEC sp_rename N'[odd schema ]]name].[weird table ]]x].[col with space]', N'renamed ]col', N'COLUMN';"
      );
      expect(sql).toContain(
        "EXEC sp_rename N'[odd schema ]]name].[weird table ]]x]', N'weird table ]x2', N'OBJECT';"
      );
    });

    it('drops and re-creates an index behind a UNIQUE constraint as a constraint', () => {
      const uq: IndexDefinition = {
        name: 'UQ_k',
        columns: ['k'],
        unique: true,
        isUniqueConstraint: true,
        indexType: 'NONCLUSTERED',
        isPrimary: false
      };
      const before: TableDefinition = {
        name: 't',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('k', 'INT', { originalName: 'k' })
        ],
        indexes: [uq]
      };
      const removed = buildMssqlPreviewSQL({ ...before, indexes: [] }, 'edit', before, 'dbo');
      expect(removed).toContain('ALTER TABLE [dbo].[t] DROP CONSTRAINT [UQ_k];');
      expect(removed).not.toContain('DROP INDEX [UQ_k]');
      const changed = buildMssqlPreviewSQL(
        { ...before, indexes: [{ ...uq, descending: [true] }] },
        'edit',
        before,
        'dbo'
      );
      expect(changed).not.toContain('DROP INDEX [UQ_k]');
      expect(changed).toContain('ADD CONSTRAINT [UQ_k] UNIQUE NONCLUSTERED ([k] DESC)');
    });

    it('re-creates a changed index under a column renamed in the same save', () => {
      const before: TableDefinition = {
        name: 't',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('k', 'INT', { originalName: 'k' })
        ],
        indexes: [
          {
            name: 'IX_k',
            columns: ['k'],
            unique: false,
            indexType: 'NONCLUSTERED',
            isPrimary: false
          }
        ]
      };
      const after: TableDefinition = {
        ...before,
        columns: [before.columns[0], { ...before.columns[1], name: 'k2' }],
        indexes: [{ ...before.indexes![0], unique: true }]
      };
      const sql = buildMssqlPreviewSQL(after, 'edit', before, 'dbo');
      expect(sql.indexOf("sp_rename N'[dbo].[t].[k]'")).toBeLessThan(
        sql.indexOf('CREATE UNIQUE NONCLUSTERED INDEX [IX_k]')
      );
      expect(sql).toMatch(/CREATE UNIQUE NONCLUSTERED INDEX \[IX_k\] ON \[dbo\]\.\[t\] \(\[k2\]\)/);
    });

    it('drops a removed column together with the index, CHECK and FK that pointed at it, and does not re-create them', () => {
      const before: TableDefinition = {
        name: 'deps',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('target', 'INT', { originalName: 'target' }),
          col('other', 'INT', { originalName: 'other' })
        ],
        indexes: [
          {
            name: 'IX_target',
            columns: ['target'],
            unique: false,
            indexType: 'NONCLUSTERED',
            isPrimary: false
          },
          {
            name: 'IX_other_inc',
            columns: ['other'],
            includeColumns: ['target'],
            unique: false,
            indexType: 'NONCLUSTERED',
            isPrimary: false
          }
        ],
        checks: [{ name: 'CK_target', expression: '[target] >= 0', enforced: true }]
      };
      // the editor keeps listing them after the column row is removed
      const after: TableDefinition = {
        ...before,
        columns: [before.columns[0], before.columns[2]]
      };
      const sql = buildMssqlPreviewSQL(after, 'edit', before, 'dbo');
      expect(sql).toContain('DROP COLUMN [target]');
      expect(sql).not.toMatch(/CREATE .*INDEX \[IX_target\]/);
      expect(sql).not.toMatch(/ADD CONSTRAINT \[CK_target\]/);
      // the index that merely INCLUDEd it comes back without it
      expect(sql).toMatch(
        /CREATE NONCLUSTERED INDEX \[IX_other_inc\] ON \[dbo\]\.\[deps\] \(\[other\]\);/
      );
    });

    it('keeps an index on a column that is renamed in the same save', () => {
      const before: TableDefinition = {
        name: 't',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('k', 'INT', { originalName: 'k' })
        ],
        indexes: [
          {
            name: 'IX_k',
            columns: ['k'],
            unique: false,
            indexType: 'NONCLUSTERED',
            isPrimary: false
          }
        ]
      };
      const renamed: TableDefinition = {
        ...before,
        columns: [before.columns[0], { ...before.columns[1], name: 'k2', originalName: 'k' }]
      };
      const sql = buildMssqlPreviewSQL(renamed, 'edit', before, 'dbo');
      expect(sql).toContain("sp_rename N'[dbo].[t].[k]', N'k2', N'COLUMN';");
      expect(sql).not.toContain('IX_k');
    });

    it('re-creates a computed column when its expression changes, instead of ignoring the edit', () => {
      const before: TableDefinition = {
        name: 'deps',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true, originalName: 'id' }),
          col('target', 'INT', { originalName: 'target' }),
          col('dbl', 'INT', {
            originalName: 'dbl',
            isGenerated: true,
            generationExpression: '([target]*(2))',
            generationType: 'VIRTUAL'
          })
        ],
        indexes: []
      };
      const after: TableDefinition = {
        ...before,
        columns: [
          before.columns[0],
          before.columns[1],
          { ...before.columns[2], generationExpression: '[target] * 3' }
        ]
      };
      const sql = buildMssqlPreviewSQL(after, 'edit', before, 'dbo');
      expect(sql).toContain('DROP COLUMN [dbl]');
      expect(sql).toContain('ADD [dbl] AS ([target] * 3)');
      expect(sql.indexOf('DROP COLUMN [dbl]')).toBeLessThan(sql.indexOf('ADD [dbl]'));
      expect(buildMssqlPreviewSQL(before, 'edit', before, 'dbo')).toMatch(/No (pending )?changes/i);
    });

    it('handles adding columns', () => {
      const updatedDef: TableDefinition = {
        ...initialDef,
        columns: [
          ...initialDef.columns,
          col('role', 'NVARCHAR', { length: '50', nullable: false, defaultValue: 'user' })
        ]
      };

      const sql = buildMssqlPreviewSQL(updatedDef, 'edit', initialDef, 'dbo');
      expect(sql).toContain(
        "ALTER TABLE [dbo].[users] ADD [role] NVARCHAR(50) NOT NULL CONSTRAINT [DF_users_role] DEFAULT ('user');"
      );
    });

    it('handles dropping a column with default and index without duplicate drops', () => {
      const updatedDef: TableDefinition = {
        ...initialDef,
        columns: initialDef.columns.filter(c => c.name !== 'legacy_data'),
        indexes: initialDef.indexes.filter(i => i.name !== 'IX_users_legacy')
      };

      const sql = buildMssqlPreviewSQL(updatedDef, 'edit', initialDef, 'dbo');
      expect(sql).toContain('DROP INDEX [IX_users_legacy] ON [dbo].[users];');
      expect(sql).toContain('ALTER TABLE [dbo].[users] DROP CONSTRAINT [DF_users_legacy_data];');
      expect(sql).toContain('ALTER TABLE [dbo].[users] DROP COLUMN [legacy_data];');

      // Check drop order: index and constraint dropped before column
      const dropIdxPos = sql.indexOf('DROP INDEX [IX_users_legacy]');
      const dropDfPos = sql.indexOf('DROP CONSTRAINT [DF_users_legacy_data]');
      const dropColPos = sql.indexOf('DROP COLUMN [legacy_data]');
      expect(dropIdxPos).toBeLessThan(dropColPos);
      expect(dropDfPos).toBeLessThan(dropColPos);

      // Verify no duplicate drop index
      const occurrences = sql.split('DROP INDEX [IX_users_legacy]').length - 1;
      expect(occurrences).toBe(1);
    });

    it('does not emit DROP CONSTRAINT for column that had no default value', () => {
      const defWithoutDefault: TableDefinition = {
        name: 'notes',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('content', 'NVARCHAR', { length: 'MAX', nullable: true })
        ],
        indexes: []
      };
      const defDropped: TableDefinition = {
        name: 'notes',
        columns: [col('id', 'INT', { nullable: false, isPrimaryKey: true })],
        indexes: []
      };

      const sql = buildMssqlPreviewSQL(defDropped, 'edit', defWithoutDefault, 'dbo');
      expect(sql).toContain('ALTER TABLE [dbo].[notes] DROP COLUMN [content];');
      expect(sql).not.toContain('DROP CONSTRAINT [DF_notes_content]');
    });

    it('handles column rename via sp_rename with bare new name', () => {
      const updatedDef: TableDefinition = {
        ...initialDef,
        columns: initialDef.columns.map(c =>
          c.name === 'email' ? { ...c, name: 'email_address', originalName: 'email' } : c
        )
      };

      const sql = buildMssqlPreviewSQL(updatedDef, 'edit', initialDef, 'dbo');
      expect(sql).toContain(
        "EXEC sp_rename N'[dbo].[users].[email]', N'email_address', N'COLUMN';"
      );
      expect(sql).not.toContain("N'[dbo].[email_address]'");
    });

    it('handles ALTER COLUMN on an indexed column by dropping and recreating index around it', () => {
      const updatedDef: TableDefinition = {
        ...initialDef,
        columns: initialDef.columns.map(c => (c.name === 'email' ? { ...c, length: '200' } : c))
      };

      const sql = buildMssqlPreviewSQL(updatedDef, 'edit', initialDef, 'dbo');
      expect(sql).toContain('DROP INDEX [IX_users_email] ON [dbo].[users];');
      expect(sql).toContain(
        'ALTER TABLE [dbo].[users] ALTER COLUMN [email] VARCHAR(200) NOT NULL;'
      );
      expect(sql).toContain(
        'CREATE UNIQUE NONCLUSTERED INDEX [IX_users_email] ON [dbo].[users] ([email]);'
      );

      // Check order: drop index -> alter column -> create index
      const dropPos = sql.indexOf('DROP INDEX [IX_users_email]');
      const alterPos = sql.indexOf('ALTER COLUMN [email]');
      const createPos = sql.indexOf('CREATE UNIQUE NONCLUSTERED INDEX [IX_users_email]');
      expect(dropPos).toBeLessThan(alterPos);
      expect(alterPos).toBeLessThan(createPos);
    });

    it('handles changing a column default by dropping old constraint and adding new constraint', () => {
      const updatedDef: TableDefinition = {
        ...initialDef,
        columns: initialDef.columns.map(c =>
          c.name === 'status' ? { ...c, defaultValue: 'inactive' } : c
        )
      };

      const sql = buildMssqlPreviewSQL(updatedDef, 'edit', initialDef, 'dbo');
      expect(sql).toContain('ALTER TABLE [dbo].[users] DROP CONSTRAINT [DF_users_status];');
      expect(sql).toContain(
        "ALTER TABLE [dbo].[users] ADD CONSTRAINT [DF_users_status] DEFAULT ('inactive') FOR [status];"
      );
    });

    it('gives a default its own name again', () => {
      const named: TableDefinition = {
        name: 'users',
        columns: [col('n', 'INT', { defaultValue: '((0))', defaultConstraintName: 'my_default' })],
        indexes: []
      };
      const added = 'ADD CONSTRAINT [my_default] DEFAULT';
      for (const change of [{ type: 'BIGINT' }, { defaultValue: '1' }]) {
        const changed = { ...named, columns: [{ ...named.columns[0], ...change }] };
        expect(buildMssqlPreviewSQL(changed, 'edit', named, 'dbo')).toContain(added);
      }
    });

    it('drops PK constraint before dropping a PK column', () => {
      const defWithCompositePk: TableDefinition = {
        name: 'order_items',
        columns: [
          col('order_id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('item_id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('qty', 'INT', { nullable: false })
        ],
        indexes: []
      };

      const updatedDef: TableDefinition = {
        name: 'order_items',
        columns: [
          col('order_id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('qty', 'INT', { nullable: false })
        ],
        indexes: []
      };

      const sql = buildMssqlPreviewSQL(updatedDef, 'edit', defWithCompositePk, 'dbo');
      const dropPkPos = sql.indexOf('DROP CONSTRAINT [PK_order_items]');
      const dropColPos = sql.indexOf('DROP COLUMN [item_id]');
      const addPkPos = sql.indexOf('ADD CONSTRAINT [PK_order_items] PRIMARY KEY');

      expect(dropPkPos).toBeGreaterThanOrEqual(0);
      expect(dropColPos).toBeGreaterThanOrEqual(0);
      expect(addPkPos).toBeGreaterThanOrEqual(0);
      expect(dropPkPos).toBeLessThan(dropColPos);
      expect(dropColPos).toBeLessThan(addPkPos);
    });

    it('generates fallback names for new FKs and Checks when name is omitted in edit mode', () => {
      const updatedDef: TableDefinition = {
        ...initialDef,
        foreignKeys: [
          {
            name: '',
            columns: ['email'],
            referencedTable: 'accounts',
            referencedColumns: ['email_address'],
            onDelete: 'CASCADE',
            onUpdate: 'NO ACTION'
          }
        ],
        checks: [
          {
            name: '',
            expression: "[status] IN ('active', 'inactive')",
            enforced: true
          }
        ]
      };

      const sql = buildMssqlPreviewSQL(updatedDef, 'edit', initialDef, 'dbo');
      expect(sql).toContain('CONSTRAINT [FK_users_email]');
      expect(sql).toContain('CONSTRAINT [CK_users_1]');
    });

    it('refuses to modify system-versioned temporal tables', () => {
      const temporalDef: TableDefinition = {
        ...initialDef,
        isVirtual: true
      };

      const sql = buildMssqlPreviewSQL(temporalDef, 'edit', temporalDef, 'dbo');
      expect(sql).toContain('-- System-versioned temporal tables cannot be modified directly');
    });

    it('returns standard no pending changes comment with CREATE form when definitions are identical', () => {
      const sql = buildMssqlPreviewSQL(initialDef, 'edit', initialDef, 'dbo');
      expect(sql).toContain(
        '-- No pending changes — showing the current table definition for reference.'
      );
      expect(sql).toContain('CREATE TABLE [dbo].[users] (');
    });
  });

  describe('router integration in sqlBuilder', () => {
    it('routes mssql dialect to buildMssqlPreviewSQL', () => {
      const def: TableDefinition = {
        name: 'test_table',
        columns: [col('id', 'INT', { nullable: false, isPrimaryKey: true })],
        indexes: []
      };

      const sql = buildPreviewSQL(def, 'create', undefined, 'mssql');
      expect(sql).toContain('CREATE TABLE [dbo].[test_table] (');
      expect(sql).toContain('[id] INT NOT NULL');
    });
  });
});

describe('indexIsDefinable (editor validation: "index has no columns")', () => {
  const base = { name: 'ix', unique: false, isPrimary: false, indexType: 'NONCLUSTERED' as const };
  it('accepts a nonclustered columnstore index whose columns are listed as included', () => {
    expect(
      indexIsDefinable({
        ...base,
        columns: [],
        includeColumns: ['a', 'b'],
        indexType: 'NONCLUSTERED COLUMNSTORE'
      })
    ).toBe(true);
  });
  it('accepts a clustered columnstore index, which has no column list at all', () => {
    expect(indexIsDefinable({ ...base, columns: [], indexType: 'CLUSTERED COLUMNSTORE' })).toBe(
      true
    );
  });
  it('still rejects an ordinary index with no key column', () => {
    expect(indexIsDefinable({ ...base, columns: [], includeColumns: ['a'] })).toBe(false);
    expect(indexIsDefinable({ ...base, columns: ['a'] })).toBe(true);
  });
});

describe('buildMssqlPreviewSQL (create) keeps the key and the exotic indexes re-creatable', () => {
  const cols = [
    {
      name: 'id',
      type: 'INT',
      nullable: false,
      isPrimaryKey: true,
      isAutoIncrement: false,
      isUnique: false
    },
    {
      name: 'ord',
      type: 'INT',
      nullable: false,
      isPrimaryKey: false,
      isAutoIncrement: false,
      isUnique: false
    },
    {
      name: 'doc',
      type: 'XML',
      nullable: true,
      isPrimaryKey: false,
      isAutoIncrement: false,
      isUnique: false
    }
  ] as unknown as TableDefinition['columns'];

  it('a NONCLUSTERED primary key stays nonclustered under its own name, so the clustered index can follow', () => {
    const sql = buildMssqlPreviewSQL(
      {
        name: 'pk_ref',
        schema: 'safe',
        columns: cols,
        indexes: [
          {
            name: 'PK_pk_ref',
            columns: ['id'],
            unique: true,
            isPrimary: true,
            indexType: 'NONCLUSTERED'
          },
          {
            name: 'CX_pk_ref_ord',
            columns: ['ord'],
            unique: true,
            isPrimary: false,
            indexType: 'CLUSTERED'
          }
        ],
        foreignKeys: [],
        checks: []
      } as unknown as TableDefinition,
      'create',
      undefined,
      'safe'
    );
    expect(sql).toContain('CONSTRAINT [PK_pk_ref] PRIMARY KEY NONCLUSTERED ([id])');
    expect(sql).toContain('CREATE UNIQUE CLUSTERED INDEX [CX_pk_ref_ord]');
    expect(sql).not.toMatch(/PRIMARY KEY \(/);
  });

  it('writes PRIMARY XML, secondary XML and spatial indexes in their own forms', () => {
    const sql = buildMssqlPreviewSQL(
      {
        name: 'exotic',
        schema: 'safe',
        columns: cols,
        indexes: [
          {
            name: 'PXML',
            columns: ['doc'],
            unique: false,
            isPrimary: false,
            indexType: 'XML',
            isPrimaryXml: true
          },
          {
            name: 'SXML',
            columns: ['doc'],
            unique: false,
            isPrimary: false,
            indexType: 'XML',
            createOptions: 'USING XML INDEX [PXML] FOR PATH'
          },
          {
            name: 'SPAT',
            columns: ['ord'],
            unique: false,
            isPrimary: false,
            indexType: 'SPATIAL',
            createOptions: 'USING GEOMETRY_AUTO_GRID WITH (BOUNDING_BOX = (0, 0, 10, 10))'
          }
        ],
        foreignKeys: [],
        checks: []
      } as unknown as TableDefinition,
      'create',
      undefined,
      'safe'
    );
    expect(sql).toContain('CREATE PRIMARY XML INDEX [PXML] ON [safe].[exotic] ([doc]);');
    expect(sql).toContain(
      'CREATE XML INDEX [SXML] ON [safe].[exotic] ([doc]) USING XML INDEX [PXML] FOR PATH;'
    );
    expect(sql).toContain(
      'CREATE SPATIAL INDEX [SPAT] ON [safe].[exotic] ([ord]) USING GEOMETRY_AUTO_GRID WITH (BOUNDING_BOX = (0, 0, 10, 10));'
    );
  });
});

describe('buildMssqlPreviewSQL (create) keeps UNIQUE constraints as constraints', () => {
  const cols = [
    {
      name: 'id',
      type: 'INT',
      nullable: false,
      isPrimaryKey: true,
      isAutoIncrement: false,
      isUnique: false
    },
    {
      name: 'email',
      type: 'NVARCHAR(100)',
      nullable: true,
      isPrimaryKey: false,
      isAutoIncrement: false,
      isUnique: false
    }
  ] as unknown as TableDefinition['columns'];
  const def = (isUniqueConstraint: boolean, extra: object = {}) =>
    ({
      name: 'checked',
      schema: 'safe',
      columns: cols,
      indexes: [
        {
          name: 'UQ_checked_email',
          columns: ['email'],
          unique: true,
          isPrimary: false,
          indexType: 'NONCLUSTERED',
          isUniqueConstraint,
          ...extra
        }
      ],
      foreignKeys: [],
      checks: []
    }) as unknown as TableDefinition;

  it('writes ADD CONSTRAINT … UNIQUE for an index that backs a constraint', () => {
    const sql = buildMssqlPreviewSQL(def(true), 'create', undefined, 'safe');
    expect(sql).toContain(
      'ALTER TABLE [safe].[checked] ADD CONSTRAINT [UQ_checked_email] UNIQUE NONCLUSTERED ([email]);'
    );
    expect(sql).not.toContain('CREATE UNIQUE');
  });

  it('keeps a plain unique index a plain unique index, and a filtered one too', () => {
    expect(buildMssqlPreviewSQL(def(false), 'create', undefined, 'safe')).toContain(
      'CREATE UNIQUE NONCLUSTERED INDEX [UQ_checked_email]'
    );
    expect(
      buildMssqlPreviewSQL(
        def(true, { predicate: '[email] IS NOT NULL' }),
        'create',
        undefined,
        'safe'
      )
    ).toContain('CREATE UNIQUE NONCLUSTERED INDEX');
  });
});
