import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MSSQLAdapter } from './MSSQLAdapter';
import type {
  TableDefinition,
  ColumnDefinition,
  ColumnInfo,
  IndexInfo,
  TableInfo
} from '@shared/types/query.types';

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

function colInfo(name: string, type: string, opts: Partial<ColumnInfo> = {}): ColumnInfo {
  return {
    name,
    type,
    nullable: true,
    isPrimaryKey: false,
    isAutoIncrement: false,
    ...opts
  };
}

describe('MSSQLAdapter.table', () => {
  let adapter: MSSQLAdapter;
  let querySpy: ReturnType<typeof vi.spyOn>;
  let getTablesSpy: ReturnType<typeof vi.spyOn>;
  let getColumnsSpy: ReturnType<typeof vi.spyOn>;
  let getIndexesSpy: ReturnType<typeof vi.spyOn>;
  let getForeignKeysSpy: ReturnType<typeof vi.spyOn>;
  let getCheckConstraintsSpy: ReturnType<typeof vi.spyOn>;
  let getPrimaryKeysSpy: ReturnType<typeof vi.spyOn>;
  let beginSpy: ReturnType<typeof vi.spyOn>;
  let commitSpy: ReturnType<typeof vi.spyOn>;
  let rollbackSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    adapter = new MSSQLAdapter();
    querySpy = vi.spyOn(adapter, 'query').mockResolvedValue({
      rows: [],
      fields: [],
      affectedRows: 0,
      executionTimeMs: 1,
      sql: ''
    });
    getTablesSpy = vi.spyOn(adapter, 'getTables').mockResolvedValue([]);
    getColumnsSpy = vi.spyOn(adapter, 'getColumns').mockResolvedValue([]);
    getIndexesSpy = vi.spyOn(adapter, 'getIndexes').mockResolvedValue([]);
    getForeignKeysSpy = vi.spyOn(adapter, 'getForeignKeys').mockResolvedValue([]);
    getCheckConstraintsSpy = vi.spyOn(adapter, 'getCheckConstraints').mockResolvedValue([]);
    getPrimaryKeysSpy = vi.spyOn(adapter, 'getPrimaryKeys').mockResolvedValue([]);
    beginSpy = vi.spyOn(adapter, 'beginTransaction').mockResolvedValue(undefined);
    commitSpy = vi.spyOn(adapter, 'commit').mockResolvedValue(undefined);
    rollbackSpy = vi.spyOn(adapter, 'rollback').mockResolvedValue(undefined);
  });

  function getQueries(): string[] {
    return (querySpy.mock.calls as unknown as [string, unknown[], string?][]).map(c => c[0]);
  }

  describe('createTable', () => {
    it('creates table with IDENTITY PK, columns, defaults, FKs, and indexes', async () => {
      const def: TableDefinition = {
        name: 'orders',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true, isAutoIncrement: true }),
          col('customer_id', 'INT', { nullable: false }),
          col('status', 'NVARCHAR', { length: '50', nullable: false, defaultValue: 'pending' })
        ],
        indexes: [
          {
            name: 'IX_orders_customer',
            columns: ['customer_id'],
            unique: false,
            indexType: 'NONCLUSTERED',
            isPrimary: false,
            includeColumns: ['status']
          }
        ],
        foreignKeys: [
          {
            name: 'FK_orders_customer',
            columns: ['customer_id'],
            referencedTable: 'customers',
            referencedColumns: ['id'],
            onDelete: 'CASCADE',
            onUpdate: 'NO ACTION'
          }
        ],
        checks: [
          {
            name: 'CK_orders_status',
            expression: "[status] IN ('pending', 'shipped')",
            enforced: true
          }
        ],
        comment: 'Orders table'
      };

      await adapter.createTable('test_db', def, 'dbo');

      const queries = getQueries();
      const createTableSql = queries.find(q => q.includes('CREATE TABLE [dbo].[orders]'));
      expect(createTableSql).toBeDefined();
      expect(createTableSql).toContain('[id] INT IDENTITY(1,1) NOT NULL');
      expect(createTableSql).toContain(
        "[status] NVARCHAR(50) NOT NULL CONSTRAINT [DF_orders_status] DEFAULT ('pending')"
      );
      expect(createTableSql).toContain('CONSTRAINT [PK_orders] PRIMARY KEY ([id])');
      expect(createTableSql).toContain(
        'CONSTRAINT [FK_orders_customer] FOREIGN KEY ([customer_id]) REFERENCES [dbo].[customers] ([id]) ON DELETE CASCADE'
      );
      expect(createTableSql).toContain(
        "CONSTRAINT [CK_orders_status] CHECK ([status] IN ('pending', 'shipped'))"
      );

      const createIdxSql = queries.find(q =>
        q.includes('CREATE NONCLUSTERED INDEX [IX_orders_customer]')
      );
      expect(createIdxSql).toBeDefined();
      expect(createIdxSql).toContain('INCLUDE ([status])');

      const addPropSql = queries.find(q => q.includes('sp_addextendedproperty'));
      expect(addPropSql).toBeDefined();
      expect(addPropSql).toContain('Orders table');
    });

    it('writes a quoted default and an identity seed as the preview does', async () => {
      await adapter.createTable('db', {
        name: 't',
        columns: [
          col('id', 'INT', { isAutoIncrement: true, identitySeed: '100', identityIncrement: '5' }),
          col('note', 'NVARCHAR', { defaultValue: "'it''s'" })
        ],
        indexes: []
      });
      const sql = String(querySpy.mock.calls[0][0]);
      expect(sql).toContain('IDENTITY(100,5)');
      expect(sql).toContain("DEFAULT ('it''s')");
    });

    it('forces NOT NULL on primary key columns even if nullable was true', async () => {
      const def: TableDefinition = {
        name: 'items',
        columns: [col('id', 'INT', { nullable: true, isPrimaryKey: true })],
        indexes: []
      };

      await adapter.createTable('test_db', def, 'dbo');

      const queries = getQueries();
      const createTableSql = queries.find(q => q.includes('CREATE TABLE [dbo].[items]'));
      expect(createTableSql).toBeDefined();
      expect(createTableSql).toContain('[id] INT NOT NULL');
      expect(createTableSql).not.toContain('[id] INT NULL');
    });

    it('creates clustered columnstore index with empty columns list', async () => {
      const def: TableDefinition = {
        name: 'events',
        columns: [col('id', 'BIGINT', { nullable: false, isPrimaryKey: true })],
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

      await adapter.createTable('test_db', def, 'dbo');

      const queries = getQueries();
      const cciSql = queries.find(q =>
        q.includes('CREATE CLUSTERED COLUMNSTORE INDEX [CCI_events]')
      );
      expect(cciSql).toBeDefined();
    });
  });

  describe('dropTable', () => {
    it('executes DROP TABLE with quoted schema and table name', async () => {
      await adapter.dropTable('test_db', 'orders', 'sales');
      expect(querySpy).toHaveBeenCalledWith('DROP TABLE [sales].[orders];', [], 'test_db');
    });
  });

  describe('editTable', () => {
    it('refuses to edit system-versioned temporal table or history table', async () => {
      getTablesSpy.mockResolvedValue([
        {
          name: 'orders',
          type: 'table',
          temporalType: 'SYSTEM_VERSIONED_TEMPORAL_TABLE'
        } as TableInfo
      ]);

      const def: TableDefinition = {
        name: 'orders',
        columns: [col('id', 'INT', { nullable: false, isPrimaryKey: true })],
        indexes: []
      };

      await expect(adapter.editTable('test_db', 'orders', def, 'dbo')).rejects.toThrow(
        /Cannot edit system-versioned temporal table 'orders'/
      );

      getTablesSpy.mockResolvedValue([
        {
          name: 'orders_history',
          type: 'table',
          temporalType: 'HISTORY_TABLE'
        } as TableInfo
      ]);

      await expect(adapter.editTable('test_db', 'orders_history', def, 'dbo')).rejects.toThrow(
        /Cannot edit system-versioned temporal table 'orders_history'/
      );
    });

    it('refuses to alter identity property on existing columns', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'orders', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', {
          nullable: false,
          isPrimaryKey: true,
          isAutoIncrement: false
        })
      ]);

      const def: TableDefinition = {
        name: 'orders',
        columns: [
          col('id', 'INT', {
            nullable: false,
            isPrimaryKey: true,
            isAutoIncrement: true // changed from false to true
          })
        ],
        indexes: []
      };

      await expect(adapter.editTable('test_db', 'orders', def, 'dbo')).rejects.toThrow(
        /Cannot alter identity property on existing column 'id'/
      );
    });

    it('does not drop a nonclustered columnstore index when an unrelated column is added', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'events', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('a', 'INT')
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      // As the catalog reports it: no key columns, the columns are "included"
      getIndexesSpy.mockResolvedValue([
        {
          name: 'NCCI_events',
          columns: [],
          includeColumns: ['a'],
          unique: false,
          type: 'NONCLUSTERED COLUMNSTORE'
        } as IndexInfo
      ]);

      const def: TableDefinition = {
        name: 'events',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('a', 'INT'),
          col('extra', 'INT')
        ],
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

      await adapter.editTable('test_db', 'events', def, 'safe');
      const q = getQueries().join('\n');
      expect(q).toContain('ADD [extra] INT NULL');
      expect(q).not.toContain('DROP INDEX');
      expect(q).not.toContain('NCCI_events');
    });

    it("keeps a string column's collation when widening it (ALTER COLUMN resets it otherwise)", async () => {
      getTablesSpy.mockResolvedValue([{ name: 'collated', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('cs_col', 'VARCHAR(40)', { collation: 'Latin1_General_100_CS_AS' }),
        colInfo('bin_col', 'NVARCHAR(40)', { collation: 'Latin1_General_BIN2' })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);

      const def: TableDefinition = {
        name: 'collated',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('cs_col', 'VARCHAR', { length: '80', collation: 'Latin1_General_100_CS_AS' }),
          // collation not carried by the editor state: fall back to the live column's
          col('bin_col', 'NVARCHAR', { length: '80' })
        ],
        indexes: []
      };

      await adapter.editTable('test_db', 'collated', def, 'safe');
      const q = getQueries().join('\n');
      expect(q).toContain(
        'ALTER COLUMN [cs_col] VARCHAR(80) COLLATE Latin1_General_100_CS_AS NULL'
      );
      expect(q).toContain('ALTER COLUMN [bin_col] NVARCHAR(80) COLLATE Latin1_General_BIN2 NULL');
    });

    it('runs the whole change in one transaction and rolls back when a later statement fails', async () => {
      // Msg 515: NOT NULL over NULL data. Before this, the index and default dropped on the way to the
      // ALTER COLUMN were gone for good.
      getTablesSpy.mockResolvedValue([{ name: 'lossy', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('n', 'INT', {
          nullable: true,
          defaultConstraintName: 'DF_lossy_n',
          defaultValue: '(1)'
        })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      getIndexesSpy.mockResolvedValue([
        { name: 'IX_lossy_n', columns: ['n'], unique: false, type: 'NONCLUSTERED' } as IndexInfo
      ]);
      querySpy.mockImplementation(async (sql: string) => {
        if (/ALTER COLUMN/.test(sql)) throw new Error('Msg 515: cannot insert NULL');
        return { rows: [], fields: [], affectedRows: 0, executionTimeMs: 1, sql: '' };
      });

      const def: TableDefinition = {
        name: 'lossy',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('n', 'INT', { nullable: false, defaultValue: '(1)' })
        ],
        indexes: [
          {
            name: 'IX_lossy_n',
            columns: ['n'],
            unique: false,
            indexType: 'NONCLUSTERED',
            isPrimary: false
          }
        ]
      };

      await expect(adapter.editTable('test_db', 'lossy', def, 'safe')).rejects.toThrow(/515/);
      expect(beginSpy).toHaveBeenCalledWith('test_db');
      expect(rollbackSpy).toHaveBeenCalledTimes(1);
      expect(commitSpy).not.toHaveBeenCalled();
    });

    it('commits once when every statement succeeds', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'orders', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      const def: TableDefinition = {
        name: 'orders',
        columns: [col('id', 'INT', { nullable: false, isPrimaryKey: true }), col('extra', 'INT')],
        indexes: []
      };
      await adapter.editTable('test_db', 'orders', def, 'dbo');
      expect(commitSpy).toHaveBeenCalledTimes(1);
      expect(rollbackSpy).not.toHaveBeenCalled();
    });

    it('drops a table and a column comment that the editor cleared', async () => {
      getTablesSpy.mockResolvedValue([
        { name: 'orders', type: 'table', comment: 'Updated table comment' } as TableInfo
      ]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('note', 'VARCHAR(20)', { comment: 'Updated column comment' })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      const def: TableDefinition = {
        name: 'orders',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('note', 'VARCHAR', { length: '20' }) // comment cleared: undefined
        ],
        indexes: []
      };
      await adapter.editTable('test_db', 'orders', def, 'dbo');
      const q = getQueries().join('\n');
      expect(q.match(/sp_dropextendedproperty/g)?.length).toBe(2);
      expect(q).not.toContain('sp_addextendedproperty');
      expect(q).not.toContain('sp_updateextendedproperty');
    });

    it('leaves comments alone when they did not change', async () => {
      getTablesSpy.mockResolvedValue([
        { name: 'orders', type: 'table', comment: 'same' } as TableInfo
      ]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true, comment: 'key' })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      const def: TableDefinition = {
        name: 'orders',
        comment: 'same',
        columns: [col('id', 'INT', { nullable: false, isPrimaryKey: true, comment: 'key' })],
        indexes: []
      };
      await adapter.editTable('test_db', 'orders', def, 'dbo');
      expect(getQueries().join('\n')).not.toContain('extendedproperty');
    });

    it('escapes ] as ]] in sp_rename and qualifies OBJECT_ID lookups with brackets', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'weird table ]x', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('col with space', 'INT')
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      const def: TableDefinition = {
        name: 'weird table ]x2',
        comment: 'c',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('renamed ]col', 'INT', { originalName: 'col with space' })
        ],
        indexes: []
      };
      await adapter.editTable('test_db', 'weird table ]x', def, 'odd schema ]name');
      const q = getQueries().join('\n');
      expect(q).toContain(
        "EXEC sp_rename N'[odd schema ]]name].[weird table ]]x].[col with space]', N'renamed ]col', N'COLUMN';"
      );
      expect(q).toContain(
        "EXEC sp_rename N'[odd schema ]]name].[weird table ]]x]', N'weird table ]x2', N'OBJECT';"
      );
      // the comment upsert looks the table up by a bracketed name, not a dotted string that breaks on '.' or ']'
      expect(q).toContain("OBJECT_ID(N'[odd schema ]]name].[weird table ]]x2]')");
    });

    it('drops user statistics with a removed column and does not re-create what pointed at it', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'deps', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('target', 'INT'),
        colInfo('other', 'INT')
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      getIndexesSpy.mockResolvedValue([
        { name: 'IX_target', columns: ['target'], unique: false, type: 'NONCLUSTERED' } as IndexInfo
      ]);
      querySpy.mockImplementation(async (sql: string) => ({
        rows: /sys\.stats/.test(sql) ? [{ name: 'ST_target' }] : [],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        sql: ''
      }));
      const def: TableDefinition = {
        name: 'deps',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true, originalName: 'id' }),
          col('other', 'INT', { originalName: 'other' })
        ],
        indexes: [
          {
            name: 'IX_target',
            columns: ['target'],
            unique: false,
            indexType: 'NONCLUSTERED',
            isPrimary: false
          }
        ],
        checks: [{ name: 'CK_target', expression: '[target] >= 0', enforced: true }]
      };
      await adapter.editTable('test_db', 'deps', def, 'safe');
      const q = getQueries();
      const dropStats = q.findIndex(s => s.includes('DROP STATISTICS [safe].[deps].[ST_target]'));
      const dropCol = q.findIndex(s => s.includes('DROP COLUMN [target]'));
      expect(dropStats).toBeGreaterThanOrEqual(0);
      expect(dropStats).toBeLessThan(dropCol);
      expect(q.filter(s => s.includes('CREATE') && s.includes('IX_target'))).toEqual([]);
      expect(q.filter(s => s.includes('ADD CONSTRAINT') && s.includes('CK_target'))).toEqual([]);
    });

    it('keeps an index on a column that is renamed in the same save', async () => {
      getTablesSpy.mockResolvedValue([{ name: 't', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('k', 'INT')
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      getIndexesSpy.mockResolvedValue([
        { name: 'IX_k', columns: ['k'], unique: false, type: 'NONCLUSTERED' } as IndexInfo
      ]);
      const def: TableDefinition = {
        name: 't',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true, originalName: 'id' }),
          col('k2', 'INT', { originalName: 'k' })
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
      await adapter.editTable('test_db', 't', def, 'dbo');
      const q = getQueries().join('\n');
      expect(q).toContain("sp_rename N'[dbo].[t].[k]', N'k2', N'COLUMN'");
      expect(q).not.toContain('DROP INDEX');
    });

    it('re-creates a changed index and FK under a column renamed in the same save', async () => {
      getTablesSpy.mockResolvedValue([{ name: 't', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('k', 'INT')
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      getIndexesSpy.mockResolvedValue([
        { name: 'IX_k', columns: ['k'], unique: false, type: 'NONCLUSTERED' } as IndexInfo
      ]);
      const def: TableDefinition = {
        name: 't',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true, originalName: 'id' }),
          col('k2', 'INT', { originalName: 'k' })
        ],
        indexes: [
          {
            name: 'IX_k',
            columns: ['k'],
            includeColumns: ['k'],
            unique: true,
            indexType: 'NONCLUSTERED',
            isPrimary: false
          }
        ]
      };
      await adapter.editTable('test_db', 't', def, 'dbo');
      const q = getQueries();
      const rename = q.findIndex(s => s.includes("sp_rename N'[dbo].[t].[k]'"));
      const create = q.findIndex(s => s.includes('CREATE UNIQUE NONCLUSTERED INDEX [IX_k]'));
      expect(create).toBeGreaterThan(rename);
      expect(q[create]).toContain('([k2])');
      expect(q[create]).toContain('INCLUDE ([k2])');
    });

    it('drops and re-creates an index behind a UNIQUE constraint as a constraint (DROP INDEX is Msg 3723)', async () => {
      getTablesSpy.mockResolvedValue([{ name: 't', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('k', 'INT')
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      getIndexesSpy.mockResolvedValue([
        {
          name: 'UQ_k',
          columns: ['k'],
          unique: true,
          type: 'NONCLUSTERED',
          isUniqueConstraint: true
        } as IndexInfo
      ]);
      const def = (indexes: TableDefinition['indexes']): TableDefinition => ({
        name: 't',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true, originalName: 'id' }),
          col('k', 'INT', { originalName: 'k' })
        ],
        indexes
      });
      // removed outright
      await adapter.editTable('test_db', 't', def([]), 'dbo');
      let q = getQueries();
      expect(q.some(s => s.includes('ALTER TABLE [dbo].[t] DROP CONSTRAINT [UQ_k]'))).toBe(true);
      expect(q.some(s => s.includes('DROP INDEX [UQ_k]'))).toBe(false);

      // changed (descending key): dropped as a constraint, re-created as one
      querySpy.mockClear();
      await adapter.editTable(
        'test_db',
        't',
        def([
          {
            name: 'UQ_k',
            columns: ['k'],
            descending: [true],
            unique: true,
            isUniqueConstraint: true,
            indexType: 'NONCLUSTERED',
            isPrimary: false
          }
        ]),
        'dbo'
      );
      q = getQueries();
      expect(q.some(s => s.includes('DROP INDEX [UQ_k]'))).toBe(false);
      expect(q.some(s => s.includes('ADD CONSTRAINT [UQ_k] UNIQUE NONCLUSTERED ([k] DESC)'))).toBe(
        true
      );
    });

    it('re-creates a computed column when its expression changes, and refuses to turn a regular column into one', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'deps', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('target', 'INT'),
        colInfo('dbl', 'INT', {
          isGenerated: true,
          generationExpression: '([target]*(2))',
          generationType: 'VIRTUAL'
        })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      const def = (
        dbl: Partial<ColumnDefinition>,
        target: Partial<ColumnDefinition> = {}
      ): TableDefinition => ({
        name: 'deps',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true, originalName: 'id' }),
          col('target', 'INT', { originalName: 'target', ...target }),
          col('dbl', 'INT', {
            originalName: 'dbl',
            isGenerated: true,
            generationExpression: '([target]*(2))',
            generationType: 'VIRTUAL',
            ...dbl
          })
        ],
        indexes: []
      });

      await adapter.editTable(
        'test_db',
        'deps',
        def({ generationExpression: '[target] * 3' }),
        'safe'
      );
      const q = getQueries();
      const drop = q.findIndex(s => s.includes('DROP COLUMN [dbl]'));
      const add = q.findIndex(s => s.includes('ADD [dbl] AS ([target] * 3)'));
      expect(drop).toBeGreaterThanOrEqual(0);
      expect(add).toBeGreaterThan(drop);

      // unchanged expression: nothing to do
      querySpy.mockClear();
      await adapter.editTable('test_db', 'deps', def({}), 'safe');
      expect(getQueries().some(s => s.includes('[dbl]'))).toBe(false);

      // a regular column cannot become a computed one in place: its values would be lost
      await expect(
        adapter.editTable(
          'test_db',
          'deps',
          def({}, { isGenerated: true, generationExpression: '[id] + 1' }),
          'safe'
        )
      ).rejects.toThrow(/computed/i);
    });

    it('handles adding a column', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'users', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);

      const def: TableDefinition = {
        name: 'users',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('bio', 'NVARCHAR', { length: 'MAX', nullable: true })
        ],
        indexes: []
      };

      await adapter.editTable('test_db', 'users', def, 'dbo');

      const queries = getQueries();
      expect(queries).toContain('ALTER TABLE [dbo].[users] ADD [bio] NVARCHAR(MAX) NULL;');
    });

    it('drops dependent index, default constraint, and column in the right order', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'users', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('legacy_col', 'VARCHAR', {
          nullable: false,
          defaultValue: 'old_val',
          defaultConstraintName: 'DF_users_legacy_custom'
        })
      ]);
      getIndexesSpy.mockResolvedValue([
        {
          name: 'IX_users_legacy',
          columns: ['legacy_col'],
          unique: false,
          type: 'NONCLUSTERED',
          isPrimaryKey: false
        } as IndexInfo
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);

      const def: TableDefinition = {
        name: 'users',
        columns: [col('id', 'INT', { nullable: false, isPrimaryKey: true })],
        indexes: []
      };

      await adapter.editTable('test_db', 'users', def, 'dbo');

      const queries = getQueries();

      const dropIdxIdx = queries.indexOf('DROP INDEX [IX_users_legacy] ON [dbo].[users];');
      const dropDfIdx = queries.indexOf(
        'ALTER TABLE [dbo].[users] DROP CONSTRAINT [DF_users_legacy_custom];'
      );
      const dropColIdx = queries.indexOf('ALTER TABLE [dbo].[users] DROP COLUMN [legacy_col];');

      expect(dropIdxIdx).toBeGreaterThanOrEqual(0);
      expect(dropDfIdx).toBeGreaterThanOrEqual(0);
      expect(dropColIdx).toBeGreaterThanOrEqual(0);

      expect(dropIdxIdx).toBeLessThan(dropColIdx);
      expect(dropDfIdx).toBeLessThan(dropColIdx);
    });

    it('does not emit DROP CONSTRAINT when dropping a column with no default constraint', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'notes', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('content', 'NVARCHAR(MAX)', { nullable: true })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);

      const def: TableDefinition = {
        name: 'notes',
        columns: [col('id', 'INT', { nullable: false, isPrimaryKey: true })],
        indexes: []
      };

      await adapter.editTable('test_db', 'notes', def, 'dbo');

      const queries = getQueries();
      expect(queries).toContain('ALTER TABLE [dbo].[notes] DROP COLUMN [content];');
      const hasDropConstraint = queries.some(q => q.includes('DROP CONSTRAINT [DF_notes_content]'));
      expect(hasDropConstraint).toBe(false);
    });

    it('drops PK constraint before dropping a column in the PK', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'order_items', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('order_id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('item_id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('qty', 'INT', { nullable: false })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['order_id', 'item_id']);

      const def: TableDefinition = {
        name: 'order_items',
        columns: [
          col('order_id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('qty', 'INT', { nullable: false })
        ],
        indexes: []
      };

      await adapter.editTable('test_db', 'order_items', def, 'dbo');

      const queries = getQueries();
      const dropPkIdx = queries.findIndex(q => q.includes('DROP CONSTRAINT [PK_order_items]'));
      const dropColIdx = queries.findIndex(q => q.includes('DROP COLUMN [item_id]'));
      const addPkIdx = queries.findIndex(q =>
        q.includes('ADD CONSTRAINT [PK_order_items] PRIMARY KEY')
      );

      expect(dropPkIdx).toBeGreaterThanOrEqual(0);
      expect(dropColIdx).toBeGreaterThanOrEqual(0);
      expect(addPkIdx).toBeGreaterThanOrEqual(0);
      expect(dropPkIdx).toBeLessThan(dropColIdx);
      expect(dropColIdx).toBeLessThan(addPkIdx);
    });

    it('refuses to change the primary key when another table has a FK referencing it', async () => {
      // getForeignKeys() only ever reports FKs *from* the table being edited — it has no
      // visibility into other tables' FKs pointing at this one. Dropping the PK constraint while
      // one of those exists fails server-side (Msg 3725); this must be caught up front with an
      // actionable error instead of letting a cryptic native error surface.
      getTablesSpy.mockResolvedValue([{ name: 'order_items', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('order_id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('item_id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('qty', 'INT', { nullable: false })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['order_id', 'item_id']);
      querySpy.mockResolvedValue({
        rows: [{ fk_name: 'FK_shipments_order_items', referencing_table: 'shipments' }],
        fields: [],
        affectedRows: 0,
        executionTimeMs: 1,
        sql: ''
      });

      const def: TableDefinition = {
        name: 'order_items',
        columns: [
          col('order_id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('qty', 'INT', { nullable: false })
        ],
        indexes: []
      };

      await expect(adapter.editTable('test_db', 'order_items', def, 'dbo')).rejects.toThrow(
        /FK_shipments_order_items.*shipments/
      );

      // Must fail before actually dropping the PK constraint.
      expect(getQueries().some(q => q.includes('DROP CONSTRAINT [PK_order_items]'))).toBe(false);
    });

    it('renames a column via sp_rename with bare new name and schema-qualified old name', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'users', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('uname', 'VARCHAR(50)', { nullable: false })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);

      const def: TableDefinition = {
        name: 'users',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('username', 'VARCHAR', { originalName: 'uname', length: '50', nullable: false })
        ],
        indexes: []
      };

      await adapter.editTable('test_db', 'users', def, 'dbo');

      const queries = getQueries();
      expect(queries).toContain("EXEC sp_rename N'[dbo].[users].[uname]', N'username', N'COLUMN';");
    });

    it('alters column on an indexed column by dropping and recreating the index around it', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'users', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('email', 'VARCHAR(100)', { nullable: false })
      ]);
      getIndexesSpy.mockResolvedValue([
        {
          name: 'IX_users_email',
          columns: ['email'],
          unique: true,
          type: 'NONCLUSTERED',
          isPrimaryKey: false
        } as IndexInfo
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);

      const def: TableDefinition = {
        name: 'users',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('email', 'VARCHAR', { length: '200', nullable: false })
        ],
        indexes: [
          {
            name: 'IX_users_email',
            columns: ['email'],
            unique: true,
            indexType: 'NONCLUSTERED',
            isPrimary: false
          }
        ]
      };

      await adapter.editTable('test_db', 'users', def, 'dbo');

      const queries = getQueries();

      const dropIdx = queries.indexOf('DROP INDEX [IX_users_email] ON [dbo].[users];');
      const alterCol = queries.indexOf(
        'ALTER TABLE [dbo].[users] ALTER COLUMN [email] VARCHAR(200) NOT NULL;'
      );
      const createIdx = queries.indexOf(
        'CREATE UNIQUE NONCLUSTERED INDEX [IX_users_email] ON [dbo].[users] ([email]);'
      );

      expect(dropIdx).toBeGreaterThanOrEqual(0);
      expect(alterCol).toBeGreaterThanOrEqual(0);
      expect(createIdx).toBeGreaterThanOrEqual(0);

      expect(dropIdx).toBeLessThan(alterCol);
      expect(alterCol).toBeLessThan(createIdx);
    });

    it('changes a column default by dropping old constraint and adding new constraint', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'users', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('status', 'VARCHAR(20)', {
          nullable: false,
          defaultValue: 'pending',
          defaultConstraintName: 'DF_users_status_live'
        })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);

      const def: TableDefinition = {
        name: 'users',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('status', 'VARCHAR', { length: '20', nullable: false, defaultValue: 'active' })
        ],
        indexes: []
      };

      await adapter.editTable('test_db', 'users', def, 'dbo');

      const queries = getQueries();
      expect(queries).toContain(
        'ALTER TABLE [dbo].[users] DROP CONSTRAINT [DF_users_status_live];'
      );
      expect(queries).toContain(
        "ALTER TABLE [dbo].[users] ADD CONSTRAINT [DF_users_status_live] DEFAULT ('active') FOR [status];"
      );
    });

    it('gives a default its own name again when the type of its column changes', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'users', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('n', 'INT', { defaultValue: '((0))', defaultConstraintName: 'my_default' })
      ]);
      const def: TableDefinition = {
        name: 'users',
        columns: [col('n', 'BIGINT', { defaultValue: '((0))' })],
        indexes: []
      };
      await adapter.editTable('test_db', 'users', def, 'dbo');
      expect(getQueries()).toContain(
        'ALTER TABLE [dbo].[users] ADD CONSTRAINT [my_default] DEFAULT ((0)) FOR [n];'
      );
    });

    it('renames table via sp_rename with OBJECT type', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'old_users', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);

      const def: TableDefinition = {
        name: 'new_users',
        columns: [col('id', 'INT', { nullable: false, isPrimaryKey: true })],
        indexes: []
      };

      await adapter.editTable('test_db', 'old_users', def, 'dbo');

      const queries = getQueries();
      expect(queries).toContain("EXEC sp_rename N'[dbo].[old_users]', N'new_users', N'OBJECT';");
    });

    it('handles adding and dropping foreign keys with fallback name generation', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'orders', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('customer_id', 'INT', { nullable: false })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      getForeignKeysSpy.mockResolvedValue([
        {
          name: 'FK_orders_old',
          columns: ['customer_id'],
          referencedTable: 'old_customers',
          referencedColumns: ['id'],
          onDelete: 'NO ACTION',
          onUpdate: 'NO ACTION'
        }
      ]);

      const def: TableDefinition = {
        name: 'orders',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('customer_id', 'INT', { nullable: false })
        ],
        indexes: [],
        foreignKeys: [
          {
            name: '', // Empty name triggers fallback name generation
            columns: ['customer_id'],
            referencedTable: 'new_customers',
            referencedColumns: ['id'],
            onDelete: 'CASCADE',
            onUpdate: 'NO ACTION'
          }
        ]
      };

      await adapter.editTable('test_db', 'orders', def, 'dbo');

      const queries = getQueries();
      expect(queries).toContain('ALTER TABLE [dbo].[orders] DROP CONSTRAINT [FK_orders_old];');
      expect(queries).toContain(
        'ALTER TABLE [dbo].[orders] ADD CONSTRAINT [FK_orders_customer_id] FOREIGN KEY ([customer_id]) REFERENCES [dbo].[new_customers] ([id]) ON DELETE CASCADE;'
      );
    });

    it('handles adding and dropping check constraints with fallback name generation', async () => {
      getTablesSpy.mockResolvedValue([{ name: 'products', type: 'table' } as TableInfo]);
      getColumnsSpy.mockResolvedValue([
        colInfo('id', 'INT', { nullable: false, isPrimaryKey: true }),
        colInfo('price', 'DECIMAL(10,2)', { nullable: false })
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      getCheckConstraintsSpy.mockResolvedValue([
        {
          name: 'CK_price_old',
          expression: '[price] > 0',
          enforced: true
        }
      ]);

      const def: TableDefinition = {
        name: 'products',
        columns: [
          col('id', 'INT', { nullable: false, isPrimaryKey: true }),
          col('price', 'DECIMAL', { length: '10,2', nullable: false })
        ],
        indexes: [],
        checks: [
          {
            name: '', // Empty name triggers fallback name generation
            expression: '[price] >= 10',
            enforced: true
          }
        ]
      };

      await adapter.editTable('test_db', 'products', def, 'dbo');

      const queries = getQueries();
      expect(queries).toContain('ALTER TABLE [dbo].[products] DROP CONSTRAINT [CK_price_old];');
      expect(queries).toContain(
        'ALTER TABLE [dbo].[products] ADD CONSTRAINT [CK_products_1] CHECK ([price] >= 10);'
      );
    });
  });
});
