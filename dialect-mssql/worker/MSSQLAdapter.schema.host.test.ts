import { describe, it, expect, vi, beforeEach, type MockInstance } from 'vitest';
import { Pool } from 'tarn';
import type { Connection } from 'tedious';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { QueryResult } from '@shared/types/query.types';
import { MSSQLAdapter } from './MSSQLAdapter';
import type { MssqlSession } from './MSSQLAdapter.core';
import { indexCreateOptions } from './MSSQLAdapter.schema';

class TestableMSSQLAdapter extends MSSQLAdapter {
  declare public config: ConnectionConfig | null;
  declare public serverVersion: string;
  declare public isAzure: boolean;
  declare public metadataPools: Map<string, Pool<Connection>>;
  declare public defaultDatabase: string;
  declare public sessions: Map<string, MssqlSession>;
  declare public internalTxDatabase: string | null;
  declare public databaseAfterChange: (database?: string) => Promise<string | undefined>;
  public getOrCreateSession = vi.fn<(key: string, database?: string) => Promise<MssqlSession>>();
}

/** A query tab's pinned session, with only the connection state a rename looks at. */
function tabSession(database: string, state: { busy?: boolean; inTransaction?: boolean } = {}) {
  const session: MssqlSession = {
    sessionKey: 'tab-1',
    database,
    conn: { inTransaction: state.inTransaction ?? false } as Connection,
    busy: state.busy ?? false,
    lastUsedAt: 0,
    tranIdleSince: null,
    currentRequest: null
  };
  return session;
}

/** A real (empty) pool with a spied `destroy`, for the tests that check a cached pool is evicted. */
function createPoolWithDestroySpy() {
  const pool = new Pool<Connection>({
    create: () => Promise.reject(new Error('not used')),
    destroy: async () => {},
    min: 0,
    max: 1
  });
  const destroy = vi.spyOn(pool, 'destroy');
  return { pool, destroy };
}

function connectionConfigForHost(host: string): ConnectionConfig {
  return { id: 'test', name: 'test', dialect: 'mssql', host, port: 1433, user: 'sa' };
}

describe('MSSQLAdapter Schema', () => {
  let adapter: TestableMSSQLAdapter;
  let querySpy: MockInstance<MSSQLAdapter['query']>;

  beforeEach(() => {
    adapter = new TestableMSSQLAdapter();
    querySpy = vi.spyOn(adapter, 'query');
  });

  function fakeQueryResult(rows: Record<string, unknown>[]): QueryResult {
    return { rows, fields: [], executionTimeMs: 0, sql: '' };
  }

  describe('getDatabases', () => {
    it('queries sys.databases filtered to ONLINE and HAS_DBACCESS = 1', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([{ name: 'master' }, { name: 'darang_db' }, { name: 'sales' }])
      );

      const dbs = await adapter.getDatabases();

      expect(querySpy).toHaveBeenCalledWith(
        expect.stringContaining("state_desc = 'ONLINE' AND HAS_DBACCESS(name) = 1")
      );
      expect(dbs).toEqual(['master', 'darang_db', 'sales']);
    });
  });

  describe('getSchemas', () => {
    it('filters out system schemas (sys, information_schema, guest, db_*) by default', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ name: 'dbo' }, { name: 'sales' }]));

      const schemas = await adapter.getSchemas('darang_db', false);

      expect(querySpy).toHaveBeenCalledWith(
        expect.stringContaining("LOWER(name) NOT IN ('sys', 'information_schema', 'guest')"),
        [],
        'darang_db'
      );
      expect(schemas).toEqual(['dbo', 'sales']);
    });

    it("escapes the underscore in the db_ prefix filter so it can't hide dbo", async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ name: 'dbo' }]));
      await adapter.getSchemas('darang_db', false);
      expect(querySpy.mock.calls[0][0]).toContain("NOT LIKE 'db[_]%'");
    });

    it('includes system schemas when includeSystemSchemas is true', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          { name: 'db_owner' },
          { name: 'dbo' },
          { name: 'guest' },
          { name: 'INFORMATION_SCHEMA' },
          { name: 'sys' }
        ])
      );

      const schemas = await adapter.getSchemas('darang_db', true);

      const sqlCalled = querySpy.mock.calls[0][0] as string;
      expect(sqlCalled).not.toContain('LOWER(name) NOT IN');
      expect(schemas).toEqual(['db_owner', 'dbo', 'guest', 'INFORMATION_SCHEMA', 'sys']);
    });
  });

  describe('getTables', () => {
    it('queries sys.tables with partitions row count, temporal, memory-optimized, ledger, and comment', async () => {
      // 1. Column existence probe for ledger_type -> returns true
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ has_col: 1 }]));
      // 2. Main query
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            name: 'orders',
            type: 'table',
            row_count: 1450,
            comment: 'Customer orders table',
            temporal_type: 2, // SYSTEM_VERSIONED_TEMPORAL_TABLE
            history_table_name: 'orders_history',
            is_memory_optimized: false,
            ledger_type: 0
          },
          {
            name: 'orders_history',
            type: 'table',
            row_count: 5320,
            comment: null,
            temporal_type: 1, // HISTORY
            history_table_name: null,
            is_memory_optimized: false,
            ledger_type: 0
          },
          {
            name: 'cache_sessions',
            type: 'table',
            row_count: 120,
            comment: 'In-memory sessions',
            temporal_type: 0,
            history_table_name: null,
            is_memory_optimized: true,
            ledger_type: 0
          },
          {
            name: 'audit_log',
            type: 'table',
            row_count: 890,
            comment: null,
            temporal_type: 0,
            history_table_name: null,
            is_memory_optimized: false,
            ledger_type: 1 // Ledger table
          },
          {
            name: 'v_active_orders',
            type: 'view',
            row_count: null,
            comment: 'View of active orders',
            temporal_type: 0,
            history_table_name: null,
            is_memory_optimized: false,
            ledger_type: null
          }
        ])
      );

      const tables = await adapter.getTables('darang_db', 'dbo');

      expect(tables).toHaveLength(5);

      const orders = tables.find(t => t.name === 'orders')!;
      expect(orders.type).toBe('table');
      expect(orders.rowCount).toBe(1450);
      expect(orders.comment).toBe('Customer orders table');
      expect(orders.temporalType).toBe('SYSTEM_VERSIONED_TEMPORAL_TABLE');
      expect(orders.historyTableName).toBe('orders_history');
      expect(orders.isMemoryOptimized).toBeUndefined();
      expect(orders.isLedgerTable).toBeUndefined();

      const ordersHist = tables.find(t => t.name === 'orders_history')!;
      expect(ordersHist.temporalType).toBe('HISTORY');
      expect(ordersHist.rowCount).toBe(5320);

      const memOpt = tables.find(t => t.name === 'cache_sessions')!;
      expect(memOpt.isMemoryOptimized).toBe(true);
      expect(memOpt.rowCount).toBe(120);

      const ledger = tables.find(t => t.name === 'audit_log')!;
      expect(ledger.isLedgerTable).toBe(true);

      const view = tables.find(t => t.name === 'v_active_orders')!;
      expect(view.type).toBe('view');
      expect(view.rowCount).toBeUndefined();
      expect(view.comment).toBe('View of active orders');
    });

    it('handles older servers where ledger_type does not exist on sys.tables', async () => {
      // 1. Column probe returns empty (older SQL Server, e.g. 2017/2019)
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));
      // 2. Main query
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            name: 'users',
            type: 'table',
            row_count: 50,
            comment: null,
            temporal_type: 0,
            history_table_name: null,
            is_memory_optimized: false,
            ledger_type: null
          }
        ])
      );

      const tables = await adapter.getTables('darang_db', 'dbo');

      // Probe SQL checked sys.columns for ledger_type
      expect(querySpy.mock.calls[0][0]).toContain("name = 'ledger_type'");
      // Main SQL selected CAST(NULL AS INT) AS ledger_type rather than t.ledger_type
      expect(querySpy.mock.calls[1][0]).toContain('CAST(NULL AS INT) AS ledger_type');
      expect(tables[0].name).toBe('users');
      expect(tables[0].isLedgerTable).toBeUndefined();
    });
  });

  describe('getColumns', () => {
    it('maps types, computed columns, identity columns, default constraints, and PKs', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            column_name: 'id',
            column_id: 1,
            is_nullable: false,
            max_length: 4,
            precision: 10,
            scale: 0,
            collation_name: null,
            is_identity: true,
            is_computed: false,
            is_rowguidcol: false,
            base_type_name: 'int',
            user_type_name: 'int',
            is_user_defined: false,
            identity_seed: '1',
            identity_increment: '1',
            computed_definition: null,
            is_persisted: false,
            default_constraint_name: null,
            default_definition: null,
            comment: 'Primary key',
            is_primary_key: 1
          },
          {
            column_name: 'guid_key',
            column_id: 2,
            is_nullable: false,
            max_length: 16,
            precision: 0,
            scale: 0,
            collation_name: null,
            is_identity: false,
            is_computed: false,
            is_rowguidcol: true,
            base_type_name: 'uniqueidentifier',
            user_type_name: 'uniqueidentifier',
            is_user_defined: false,
            identity_seed: null,
            identity_increment: null,
            computed_definition: null,
            is_persisted: false,
            default_constraint_name: 'DF_orders_guid',
            default_definition: '(newsequentialid())',
            comment: null,
            is_primary_key: 0
          },
          {
            column_name: 'notes',
            column_id: 3,
            is_nullable: true,
            max_length: 510, // 510 bytes = 255 nchar
            precision: 0,
            scale: 0,
            collation_name: 'Latin1_General_CI_AS',
            is_identity: false,
            is_computed: false,
            is_rowguidcol: false,
            base_type_name: 'nvarchar',
            user_type_name: 'nvarchar',
            is_user_defined: false,
            identity_seed: null,
            identity_increment: null,
            computed_definition: null,
            is_persisted: false,
            default_constraint_name: 'DF_orders_notes',
            default_definition: "('N/A')",
            comment: null,
            is_primary_key: 0
          },
          {
            column_name: 'total_with_tax',
            column_id: 4,
            is_nullable: true,
            max_length: 9,
            precision: 18,
            scale: 2,
            collation_name: null,
            is_identity: false,
            is_computed: true,
            is_rowguidcol: false,
            base_type_name: 'decimal',
            user_type_name: 'decimal',
            is_user_defined: false,
            identity_seed: null,
            identity_increment: null,
            computed_definition: '([amount]*(1.1))',
            is_persisted: true,
            default_constraint_name: null,
            default_definition: null,
            comment: null,
            is_primary_key: 0
          }
        ])
      );

      const cols = await adapter.getColumns('darang_db', 'orders', 'dbo');

      expect(cols).toHaveLength(4);

      // Identity column & PK
      const idCol = cols[0];
      expect(idCol.name).toBe('id');
      expect(idCol.type).toBe('INT');
      expect(idCol.nullable).toBe(false);
      expect(idCol.isPrimaryKey).toBe(true);
      expect(idCol.isAutoIncrement).toBe(true);
      expect(idCol.identitySeed).toBe('1');
      expect(idCol.identityIncrement).toBe('1');
      expect(idCol.comment).toBe('Primary key');

      // ROWGUIDCOL with default constraint
      const guidCol = cols[1];
      expect(guidCol.name).toBe('guid_key');
      expect(guidCol.type).toBe('UNIQUEIDENTIFIER');
      expect(guidCol.isRowGuidCol).toBe(true);
      expect(guidCol.defaultConstraintName).toBe('DF_orders_guid');
      expect(guidCol.defaultValue).toBe('(newsequentialid())');

      // String column with nvarchar length / 2
      const notesCol = cols[2];
      expect(notesCol.name).toBe('notes');
      expect(notesCol.type).toBe('NVARCHAR(255)');
      expect(notesCol.nullable).toBe(true);
      expect(notesCol.collation).toBe('Latin1_General_CI_AS');
      expect(notesCol.defaultConstraintName).toBe('DF_orders_notes');
      expect(notesCol.defaultValue).toBe("('N/A')");

      // Computed column with STORED generation type
      const computedCol = cols[3];
      expect(computedCol.name).toBe('total_with_tax');
      expect(computedCol.type).toBe('DECIMAL(18,2)');
      expect(computedCol.isGenerated).toBe(true);
      expect(computedCol.generationType).toBe('STORED');
      expect(computedCol.generationExpression).toBe('([amount]*(1.1))');
      expect(computedCol.defaultValue).toBeUndefined();
    });

    it('resolves user-defined alias types to their base system type', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            column_name: 'phone',
            column_id: 1,
            is_nullable: true,
            max_length: 40,
            precision: 0,
            scale: 0,
            collation_name: null,
            is_identity: false,
            is_computed: false,
            is_rowguidcol: false,
            base_type_name: 'varchar',
            user_type_name: 'PhoneNumber',
            is_user_defined: true,
            identity_seed: null,
            identity_increment: null,
            computed_definition: null,
            is_persisted: false,
            default_constraint_name: null,
            default_definition: null,
            comment: null,
            is_primary_key: 0
          }
        ])
      );

      const cols = await adapter.getColumns('darang_db', 'users');
      expect(cols[0].type).toBe('VARCHAR(40)');
    });

    it('falls back to the user type name for CLR/spatial types with no base-type row', async () => {
      // geometry/geography/hierarchyid share system_type_id 240 with no self-referencing
      // (user_type_id = system_type_id) row in sys.types, so the base-type LEFT JOIN misses —
      // base_type_name comes back null and the mapping must use user_type_name instead.
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            column_name: 'location',
            column_id: 1,
            is_nullable: true,
            max_length: -1,
            precision: 0,
            scale: 0,
            collation_name: null,
            is_identity: false,
            is_computed: false,
            is_rowguidcol: false,
            base_type_name: null,
            user_type_name: 'geometry',
            is_user_defined: false,
            identity_seed: null,
            identity_increment: null,
            computed_definition: null,
            is_persisted: false,
            default_constraint_name: null,
            default_definition: null,
            comment: null,
            is_primary_key: 0
          }
        ])
      );

      const cols = await adapter.getColumns('darang_db', 'places');
      expect(cols[0].type).toBe('GEOMETRY');
    });
  });

  describe('getIndexes', () => {
    it('maps filtered indexes, INCLUDE columns, disabled indexes, and primary keys', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            index_id: 1,
            index_name: 'PK_users',
            type_desc: 'CLUSTERED',
            is_unique: true,
            is_primary_key: true,
            is_unique_constraint: false,
            has_filter: false,
            filter_definition: null,
            is_disabled: false,
            key_ordinal: 1,
            is_descending_key: false,
            is_included_column: false,
            column_name: 'id'
          },
          {
            index_id: 2,
            index_name: 'UQ_users_email_filtered',
            type_desc: 'NONCLUSTERED',
            is_unique: true,
            is_primary_key: false,
            is_unique_constraint: true,
            has_filter: true,
            filter_definition: '([status]=(1))',
            is_disabled: false,
            key_ordinal: 1,
            is_descending_key: false,
            is_included_column: false,
            column_name: 'email'
          },
          {
            index_id: 2,
            index_name: 'UQ_users_email_filtered',
            type_desc: 'NONCLUSTERED',
            is_unique: true,
            is_primary_key: false,
            is_unique_constraint: true,
            has_filter: true,
            filter_definition: '([status]=(1))',
            is_disabled: false,
            key_ordinal: 0,
            is_descending_key: false,
            is_included_column: true,
            column_name: 'first_name'
          },
          {
            index_id: 2,
            index_name: 'UQ_users_email_filtered',
            type_desc: 'NONCLUSTERED',
            is_unique: true,
            is_primary_key: false,
            is_unique_constraint: true,
            has_filter: true,
            filter_definition: '([status]=(1))',
            is_disabled: false,
            key_ordinal: 0,
            is_descending_key: false,
            is_included_column: true,
            column_name: 'last_name'
          },
          {
            index_id: 3,
            index_name: 'IX_users_disabled',
            type_desc: 'NONCLUSTERED',
            is_unique: false,
            is_primary_key: false,
            is_unique_constraint: false,
            has_filter: false,
            filter_definition: null,
            is_disabled: true,
            key_ordinal: 1,
            is_descending_key: true,
            is_included_column: false,
            column_name: 'created_at'
          }
        ])
      );

      const indexes = await adapter.getIndexes('darang_db', 'users', 'dbo');

      expect(indexes).toHaveLength(3);

      // PK Clustered index
      const pkIdx = indexes.find(i => i.name === 'PK_users')!;
      expect(pkIdx.type).toBe('CLUSTERED');
      expect(pkIdx.unique).toBe(true);
      expect(pkIdx.isPrimaryKey).toBe(true);
      expect(pkIdx.columns).toEqual(['id']);
      expect(pkIdx.includeColumns).toBeUndefined();

      // Unique filtered index with INCLUDE columns
      const filteredIdx = indexes.find(i => i.name === 'UQ_users_email_filtered')!;
      expect(filteredIdx.type).toBe('NONCLUSTERED');
      expect(filteredIdx.unique).toBe(true);
      expect(filteredIdx.isUniqueConstraint).toBe(true);
      expect(filteredIdx.columns).toEqual(['email']);
      expect(filteredIdx.includeColumns).toEqual(['first_name', 'last_name']);
      expect(filteredIdx.filterDefinition).toBe('([status]=(1))');

      // Disabled index with descending column
      const disabledIdx = indexes.find(i => i.name === 'IX_users_disabled')!;
      expect(disabledIdx.isDisabled).toBe(true);
      expect(disabledIdx.columns).toEqual(['created_at']);
      expect(disabledIdx.descending).toEqual([true]);
    });
  });

  describe('getForeignKeys', () => {
    it('maps foreign keys with referential actions and disabled state', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            constraint_name: 'FK_orders_users',
            column_name: 'user_id',
            referenced_table: 'users',
            referenced_schema: 'dbo',
            referenced_column: 'id',
            delete_referential_action_desc: 'CASCADE',
            update_referential_action_desc: 'NO_ACTION',
            is_disabled: false
          },
          {
            constraint_name: 'FK_orders_discounts',
            column_name: 'discount_id',
            referenced_table: 'discounts',
            referenced_schema: 'pricing',
            referenced_column: 'id',
            delete_referential_action_desc: 'SET_NULL',
            update_referential_action_desc: 'SET_DEFAULT',
            is_disabled: true
          }
        ])
      );

      const fks = await adapter.getForeignKeys('darang_db', 'orders', 'dbo');

      expect(fks).toHaveLength(2);

      expect(fks[0]).toEqual({
        name: 'FK_orders_users',
        column: 'user_id',
        referencedTable: 'users',
        referencedSchema: 'dbo',
        referencedColumn: 'id',
        onDelete: 'CASCADE',
        onUpdate: 'NO ACTION',
        isDisabled: undefined
      });

      expect(fks[1]).toEqual({
        name: 'FK_orders_discounts',
        column: 'discount_id',
        referencedTable: 'discounts',
        referencedSchema: 'pricing',
        referencedColumn: 'id',
        onDelete: 'SET NULL',
        onUpdate: 'SET DEFAULT',
        isDisabled: true
      });
    });
  });

  describe('getCheckConstraints', () => {
    it('queries check constraints and sets enforced from is_disabled', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            name: 'CK_orders_qty',
            expression: '([qty]>(0))',
            is_disabled: false
          },
          {
            name: 'CK_orders_legacy_status',
            expression: "([status]<>'obsolete')",
            is_disabled: true
          }
        ])
      );

      const checks = await adapter.getCheckConstraints('darang_db', 'orders', 'dbo');

      expect(checks).toEqual([
        {
          name: 'CK_orders_qty',
          expression: '([qty]>(0))',
          enforced: true
        },
        {
          name: 'CK_orders_legacy_status',
          expression: "([status]<>'obsolete')",
          enforced: false
        }
      ]);
    });
  });

  describe('getPrimaryKeys', () => {
    it('returns primary key column names ordered by key_ordinal', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([{ column_name: 'tenant_id' }, { column_name: 'user_id' }])
      );

      const pks = await adapter.getPrimaryKeys('darang_db', 'user_tenants', 'dbo');

      expect(querySpy).toHaveBeenCalledWith(
        expect.stringContaining('i.is_primary_key = 1'),
        ['dbo', 'user_tenants'],
        'darang_db'
      );
      expect(pks).toEqual(['tenant_id', 'user_id']);
    });
  });

  describe('getSequences', () => {
    it('queries sys.sequences with bounds and cycling attributes', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          {
            name: 'order_number_seq',
            data_type: 'bigint',
            start_value: '1000',
            minimum_value: '1',
            maximum_value: '9223372036854775807',
            increment_by: '1',
            is_cycling: false
          }
        ])
      );

      const sequences = await adapter.getSequences('darang_db', 'dbo');

      expect(sequences).toEqual([
        {
          name: 'order_number_seq',
          dataType: 'bigint',
          startValue: '1000',
          minValue: '1',
          maxValue: '9223372036854775807',
          incrementBy: '1',
          cycle: false
        }
      ]);
    });
  });

  describe('getCollations, createDatabase, dropDatabase, editDatabase', () => {
    it('getCollations returns sorted collation list', async () => {
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          { name: 'Latin1_General_100_CI_AS' },
          { name: 'SQL_Latin1_General_CP1_CI_AS' }
        ])
      );

      const collations = await adapter.getCollations();
      expect(collations).toEqual(['Latin1_General_100_CI_AS', 'SQL_Latin1_General_CP1_CI_AS']);
    });

    it('createDatabase executes CREATE DATABASE on master', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.createDatabase('my_db', 'Latin1_General_CI_AS');

      expect(querySpy).toHaveBeenCalledWith(
        'CREATE DATABASE [my_db] COLLATE Latin1_General_CI_AS;',
        [],
        'master'
      );
    });

    it('dropDatabase executes DROP DATABASE on master', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.dropDatabase('my_db');

      expect(querySpy).toHaveBeenCalledWith('DROP DATABASE [my_db];', [], 'master');
    });

    it('editDatabase changes the collation, then the name, on master', async () => {
      querySpy.mockResolvedValue(fakeQueryResult([]));

      await adapter.editDatabase('old_db', 'new_db', 'Latin1_General_CI_AS');

      expect(querySpy.mock.calls).toEqual([
        ['ALTER DATABASE [old_db] COLLATE Latin1_General_CI_AS;', [], 'master'],
        ['ALTER DATABASE [old_db] MODIFY NAME = [new_db];', [], 'master']
      ]);
    });

    it('editDatabase does not rename when the collation is refused', async () => {
      adapter.defaultDatabase = 'old_db';
      querySpy.mockRejectedValueOnce(new Error('schema-bound objects depend on the collation'));

      await expect(
        adapter.editDatabase('old_db', 'new_db', 'Latin1_General_CI_AS')
      ).rejects.toThrow(/schema-bound/);

      expect(querySpy).toHaveBeenCalledTimes(1);
      expect(adapter.defaultDatabase).toBe('old_db');
    });

    it('editDatabase alters only collation if oldName equals newName', async () => {
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.editDatabase('same_db', 'same_db', 'Latin1_General_CI_AS');

      expect(querySpy).toHaveBeenCalledTimes(1);
      expect(querySpy).toHaveBeenCalledWith(
        'ALTER DATABASE [same_db] COLLATE Latin1_General_CI_AS;',
        [],
        'master'
      );
    });

    it('createDatabase rejects a collation name that is not a plain identifier', async () => {
      await expect(
        adapter.createDatabase('my_db', "Latin1_General_CI_AS; EXEC xp_cmdshell 'x'; --")
      ).rejects.toThrow(/Invalid collation name/);
      expect(querySpy).not.toHaveBeenCalled();
    });

    it('editDatabase rejects a collation name that is not a plain identifier', async () => {
      await expect(
        adapter.editDatabase('db', 'db', "CI_AS'); DROP TABLE users; --")
      ).rejects.toThrow(/Invalid collation name/);
      expect(querySpy).not.toHaveBeenCalled();
    });

    it('dropDatabase evicts a cached metadata pool for that database before dropping it', async () => {
      const { pool, destroy } = createPoolWithDestroySpy();
      adapter.metadataPools.set('my_db', pool);
      querySpy.mockResolvedValueOnce(fakeQueryResult([]));

      await adapter.dropDatabase('my_db');

      expect(destroy).toHaveBeenCalledTimes(1);
      expect(adapter.metadataPools.has('my_db')).toBe(false);
      expect(querySpy).toHaveBeenCalledWith('DROP DATABASE [my_db];', [], 'master');
    });

    describe('dropDatabase on an open database', () => {
      it('moves an idle query tab out of the database first, and leaves the other tabs alone', async () => {
        adapter.sessions.set('tab-1', tabSession('My_DB'));
        adapter.sessions.set('tab-2', { ...tabSession('other_db'), sessionKey: 'tab-2' });
        querySpy.mockImplementation(async () => {
          expect(adapter.getOrCreateSession.mock.calls).toEqual([['tab-1', 'master']]);
          return fakeQueryResult([]);
        });

        await adapter.dropDatabase('my_db');

        expect(querySpy).toHaveBeenCalledWith('DROP DATABASE [my_db];', [], 'master');
      });

      it.each([{ busy: true }, { inTransaction: true }])(
        'refuses while a query tab is in use: %o',
        async state => {
          adapter.sessions.set('tab-1', tabSession('my_db', state));
          querySpy.mockResolvedValue(fakeQueryResult([]));

          await expect(adapter.dropDatabase('my_db')).rejects.toThrow(
            /still running a query or a transaction/
          );
          expect(querySpy).not.toHaveBeenCalled();
        }
      );

      it('refuses to drop master, instead of waiting for itself', async () => {
        await expect(adapter.dropDatabase('Master')).rejects.toThrow(/^Cannot change "Master"/);
        expect(querySpy).not.toHaveBeenCalled();
      });

      it('runs overlapping drops one after the other', async () => {
        let running = 0;
        querySpy.mockImplementation(async () => {
          expect(++running).toBe(1);
          await new Promise(resolve => setTimeout(resolve, 0));
          running--;
          return fakeQueryResult([]);
        });

        await Promise.all(['a', 'b', 'c'].map(name => adapter.dropDatabase(name)));

        expect(querySpy).toHaveBeenCalledTimes(3);
      });

      it('holds calls for the database until the drop is over', async () => {
        let answer: () => void = () => {};
        querySpy.mockImplementation(
          () => new Promise(resolve => (answer = () => resolve(fakeQueryResult([]))))
        );
        const drop = adapter.dropDatabase('my_db');
        await vi.waitFor(() => expect(querySpy).toHaveBeenCalled());
        const settled = vi.fn();
        const held = adapter.databaseAfterChange('My_DB::app').finally(settled);
        expect(await adapter.databaseAfterChange('master')).toBe('master');
        expect(settled).not.toHaveBeenCalled();

        answer();
        await Promise.all([drop, held]);
        // The server says that it is gone.
        expect(await held).toBe('my_db::app');
      });
    });

    describe('editDatabase on an open database', () => {
      it.each([
        ['rename', 'new_db', undefined],
        ['collation change', 'old_db', 'Latin1_General_CI_AS']
      ])('closes its own pool before a %s', async (_what, newName, collation) => {
        const { pool, destroy } = createPoolWithDestroySpy();
        adapter.metadataPools.set('Old_DB', pool);
        querySpy.mockImplementation(async () => {
          expect(destroy).toHaveBeenCalledTimes(1);
          return fakeQueryResult([]);
        });

        await adapter.editDatabase('old_db', newName, collation);

        expect(querySpy).toHaveBeenCalledTimes(1);
        expect(adapter.metadataPools.size).toBe(0);
      });

      it('moves an idle query tab out of the database, and leaves the other tabs alone', async () => {
        adapter.sessions.set('tab-1', tabSession('old_db'));
        adapter.sessions.set('tab-2', { ...tabSession('other_db'), sessionKey: 'tab-2' });
        querySpy.mockResolvedValue(fakeQueryResult([]));

        await adapter.editDatabase('old_db', 'new_db');

        expect(adapter.getOrCreateSession.mock.calls).toEqual([['tab-1', 'master']]);
      });

      it.each([{ busy: true }, { inTransaction: true }])(
        'refuses while a query tab is in use: %o',
        async state => {
          adapter.sessions.set('tab-1', tabSession('old_db', state));

          await expect(adapter.editDatabase('old_db', 'new_db')).rejects.toThrow(
            /still running a query or a transaction/
          );
          expect(querySpy).not.toHaveBeenCalled();
          expect(adapter.getOrCreateSession).not.toHaveBeenCalled();
        }
      );

      it('refuses to rename master, instead of waiting for itself', async () => {
        await expect(adapter.editDatabase('master', 'new_db')).rejects.toThrow(
          /^Cannot change "master"/
        );
        expect(querySpy).not.toHaveBeenCalled();
      });

      it('refuses while an internal transaction is open in the database', async () => {
        adapter.internalTxDatabase = 'old_db';

        await expect(adapter.editDatabase('old_db', 'new_db')).rejects.toThrow(
          /still running a query or a transaction/
        );
        expect(querySpy).not.toHaveBeenCalled();
      });

      it('leaves a tab alone that was put to use while another one was moving', async () => {
        const second = { ...tabSession('old_db'), sessionKey: 'tab-2' };
        adapter.sessions.set('tab-1', tabSession('old_db'));
        adapter.sessions.set('tab-2', second);
        adapter.getOrCreateSession.mockImplementation(async () => {
          second.busy = true;
          return second;
        });

        await expect(adapter.editDatabase('old_db', 'new_db')).rejects.toThrow(
          /still running a query or a transaction/
        );
        expect(adapter.getOrCreateSession.mock.calls).toEqual([['tab-1', 'master']]);
      });

      it('gives up when its own pool stays busy, and leaves that pool alone', async () => {
        const { pool, destroy } = createPoolWithDestroySpy();
        vi.spyOn(pool, 'numUsed').mockReturnValue(1);
        adapter.metadataPools.set('old_db', pool);
        vi.useFakeTimers();
        try {
          const rename = expect(adapter.editDatabase('old_db', 'new_db')).rejects.toThrow(
            /still running a query or a transaction/
          );
          await vi.runAllTimersAsync();
          await rename;
        } finally {
          vi.useRealTimers();
        }
        expect(destroy).not.toHaveBeenCalled();
        expect(adapter.metadataPools.get('old_db')).toBe(pool);
        expect(querySpy).not.toHaveBeenCalled();
      });

      it('holds calls for the database until the rename is over, then sends them to its new name', async () => {
        adapter.defaultDatabase = 'old_db';
        let answer: () => void = () => {};
        querySpy.mockImplementation(
          () => new Promise(resolve => (answer = () => resolve(fakeQueryResult([]))))
        );
        const rename = adapter.editDatabase('old_db', 'new_db');
        await vi.waitFor(() => expect(querySpy).toHaveBeenCalled());

        const settled: string[] = [];
        const waiting = ['Old_DB', 'old_db::app', undefined].map(async database => {
          const target = await adapter.databaseAfterChange(database);
          settled.push(target ?? adapter.defaultDatabase);
        });
        expect(await adapter.databaseAfterChange('master')).toBe('master');
        expect(settled).toEqual([]);

        answer();
        await Promise.all([rename, ...waiting]);
        expect(settled).toEqual(['new_db', 'new_db::app', 'new_db']);
      });

      it('points the default and the configured database at the new name', async () => {
        adapter.config = { ...connectionConfigForHost('h'), database: 'old_db' };
        adapter.defaultDatabase = 'old_db';
        querySpy.mockResolvedValue(fakeQueryResult([]));

        await adapter.editDatabase('old_db', 'new_db');

        expect(adapter.defaultDatabase).toBe('new_db');
        expect(adapter.config?.database).toBe('new_db');
      });

      it('says that other sessions are in the way and keeps the old name', async () => {
        adapter.defaultDatabase = 'old_db';
        querySpy.mockRejectedValue(
          Object.assign(new Error('could not be exclusively locked'), { code: 'MSSQL_5030' })
        );

        await expect(adapter.editDatabase('old_db', 'new_db')).rejects.toMatchObject({
          code: 'MSSQL_5030',
          message: expect.stringMatching(
            /^Cannot change "old_db": other sessions are connected to it/
          )
        });
        expect(adapter.defaultDatabase).toBe('old_db');
      });
    });
  });

  describe('getServerStats', () => {
    it('returns server statistics when all DMV queries succeed', async () => {
      // 1. MachineName
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ machine: 'SQLPROD01' }]));
      // 2. sys.dm_os_host_info
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ host_platform: 'Linux' }]));
      // 3. @@VERSION
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([
          { ver: 'Microsoft SQL Server 2022 (RTM) - 16.0.1000.6 (X64) on Linux (Ubuntu 22.04)' }
        ])
      );
      // 4. sys.dm_exec_connections encrypt_option
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ encrypt_option: 'TRUE' }]));
      // 5. sys.dm_os_sys_info uptime, computed server-side via DATEDIFF (2 hours)
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ uptime_seconds: 7200 }]));
      // 6. sys.dm_exec_sessions
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ total: 18 }]));
      // 7. SYSDATETIME
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ st: new Date().toISOString() }]));

      // Mock config on adapter
      adapter.config = connectionConfigForHost('sql.company.internal');
      adapter.serverVersion = '16.0.1000.6';
      adapter.isAzure = false;

      const stats = await adapter.getServerStats();

      expect(stats.connected).toBe('Yes');
      expect(stats.realHostname).toBe('SQLPROD01');
      expect(stats.serverOs).toBe('Linux');
      expect(stats.serverVersion).toContain('Microsoft SQL Server 2022');
      expect(stats.sslEnabled).toBe('Yes');
      expect(stats.threads).toBe(18);
      expect(stats.uptimeSeconds).toBeGreaterThanOrEqual(7190);
      expect(stats.questions).toBe(0);
      expect(stats.compressedProtocol).toBe('No');
    });

    it('degrades gracefully to Unknown/0 when DMVs fail due to permission errors and never throws', async () => {
      querySpy.mockRejectedValue(
        new Error('VIEW SERVER STATE permission was denied in database master.')
      );

      adapter.config = connectionConfigForHost('restricted.database.windows.net');
      adapter.serverVersion = '15.0.2000';
      adapter.isAzure = false;

      const stats = await adapter.getServerStats();

      expect(stats.connected).toBe('Yes');
      expect(stats.realHostname).toBe('restricted.database.windows.net');
      expect(stats.serverOs).toBe('Unknown');
      expect(stats.serverVersion).toBe('15.0.2000');
      expect(stats.uptime).toBe('Unknown');
      expect(stats.uptimeSeconds).toBe(0);
      expect(stats.threads).toBe(0);
    });

    it('branches correctly for Azure SQL Database (isAzure = true)', async () => {
      // 1. MachineName
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ machine: 'cr4-sql-azure' }]));
      // Note: dm_os_host_info is skipped for Azure
      // 2. @@VERSION
      querySpy.mockResolvedValueOnce(
        fakeQueryResult([{ ver: 'Microsoft SQL Azure (RTM) - 12.0.2000.8' }])
      );
      // 3. encrypt_option
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ encrypt_option: 'TRUE' }]));
      // Note: sys.dm_os_sys_info is skipped for Azure
      // 4. sessions
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ total: 5 }]));
      // 5. SYSDATETIME
      querySpy.mockResolvedValueOnce(fakeQueryResult([{ st: new Date().toISOString() }]));

      adapter.config = connectionConfigForHost('mydatabase.database.windows.net');
      adapter.serverVersion = '12.0.2000.8';
      adapter.isAzure = true;

      const stats = await adapter.getServerStats();

      expect(stats.serverOs).toBe('Azure SQL Database');
      expect(stats.uptime).toBe('Unknown');
      expect(stats.uptimeSeconds).toBe(0);
      expect(stats.threads).toBe(5);
    });
  });
});

describe('indexCreateOptions', () => {
  it('writes the parent and kind of a secondary XML index, nothing for a primary one', () => {
    expect(
      indexCreateOptions({
        type_desc: 'XML',
        using_xml_index_id: 3,
        secondary_type_desc: 'PATH',
        xml_parent_name: 'PXML'
      })
    ).toBe('USING XML INDEX [PXML] FOR PATH');
    expect(indexCreateOptions({ type_desc: 'XML', using_xml_index_id: null })).toBeUndefined();
  });

  it('writes the tessellation of a geometry index with its bounding box', () => {
    expect(
      indexCreateOptions({
        type_desc: 'SPATIAL',
        tessellation_scheme: 'GEOMETRY_AUTO_GRID',
        bounding_box_xmin: 0,
        bounding_box_ymin: 0,
        bounding_box_xmax: 100,
        bounding_box_ymax: 100,
        cells_per_object: 8
      })
    ).toBe('USING GEOMETRY_AUTO_GRID WITH (BOUNDING_BOX = (0, 0, 100, 100), CELLS_PER_OBJECT = 8)');
  });

  it('needs no bounding box for geography, and lists grid levels for the non-auto schemes', () => {
    expect(
      indexCreateOptions({ type_desc: 'SPATIAL', tessellation_scheme: 'GEOGRAPHY_AUTO_GRID' })
    ).toBe('USING GEOGRAPHY_AUTO_GRID');
    expect(
      indexCreateOptions({
        type_desc: 'SPATIAL',
        tessellation_scheme: 'GEOGRAPHY_GRID',
        level_1_grid_desc: 'HIGH',
        level_2_grid_desc: 'MEDIUM'
      })
    ).toBe('USING GEOGRAPHY_GRID WITH (GRIDS = (LEVEL_1 = HIGH, LEVEL_2 = MEDIUM))');
  });

  it('is undefined for ordinary indexes', () => {
    expect(indexCreateOptions({ type_desc: 'NONCLUSTERED' })).toBeUndefined();
  });
});
