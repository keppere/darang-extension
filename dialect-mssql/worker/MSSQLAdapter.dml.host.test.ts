import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MSSQLAdapter } from './MSSQLAdapter';
import { isEligibleForDescribeFirstResultSet } from './MSSQLAdapter.dml';
import type { FieldInfo, ColumnInfo, QueryResult } from '@shared/types/query.types';

function field(name: string, opts: Partial<FieldInfo> = {}): FieldInfo {
  return {
    name,
    type: 'NVARCHAR',
    nullable: true,
    orgName: name,
    orgTable: opts.orgTable ?? 'users',
    database: opts.database ?? 'dbo',
    isExpression: false,
    ...opts
  };
}

function col(name: string, type: string, opts: Partial<ColumnInfo> = {}): ColumnInfo {
  return {
    name,
    type,
    nullable: true,
    isPrimaryKey: false,
    isAutoIncrement: false,
    ...opts
  };
}

function mockQueryResult<T = Record<string, unknown>>(
  rows: T[] = [],
  affectedRows?: number
): QueryResult<T> {
  return {
    rows,
    fields: [],
    affectedRows,
    executionTimeMs: 1,
    sql: ''
  };
}

describe('MSSQLAdapter.dml', () => {
  describe('isEligibleForDescribeFirstResultSet', () => {
    it('returns true for single plain SELECT statements', () => {
      expect(isEligibleForDescribeFirstResultSet('SELECT id, name FROM users')).toBe(true);
      expect(
        isEligibleForDescribeFirstResultSet('SELECT * FROM dbo.orders WHERE status = 1;')
      ).toBe(true);
      expect(isEligibleForDescribeFirstResultSet('\n  /* comment */ SELECT a, b FROM c  \n')).toBe(
        true
      );
    });

    it('returns true for CTE statements beginning with WITH', () => {
      const sql = `
        WITH cte AS (
          SELECT id, val FROM items
        )
        SELECT id, val FROM cte;
      `;
      expect(isEligibleForDescribeFirstResultSet(sql)).toBe(true);
    });

    it('returns false for queries inserting into temp tables or using INTO', () => {
      expect(isEligibleForDescribeFirstResultSet('SELECT * INTO #temp FROM users')).toBe(false);
      expect(isEligibleForDescribeFirstResultSet('SELECT * INTO backup_users FROM users')).toBe(
        false
      );
      expect(isEligibleForDescribeFirstResultSet('SELECT * FROM #temp')).toBe(false);
      expect(isEligibleForDescribeFirstResultSet('SELECT * FROM ##global_temp')).toBe(false);
    });

    it('returns false for EXEC or stored procedure calls', () => {
      expect(isEligibleForDescribeFirstResultSet('EXEC sp_who2')).toBe(false);
      expect(isEligibleForDescribeFirstResultSet('EXECUTE my_proc 1, 2')).toBe(false);
    });

    it('returns false for write or DDL statements', () => {
      expect(isEligibleForDescribeFirstResultSet("INSERT INTO users (name) VALUES ('Alice')")).toBe(
        false
      );
      expect(isEligibleForDescribeFirstResultSet("UPDATE users SET name = 'Bob'")).toBe(false);
      expect(isEligibleForDescribeFirstResultSet('DELETE FROM users WHERE id = 1')).toBe(false);
      expect(isEligibleForDescribeFirstResultSet('DROP TABLE users')).toBe(false);
      expect(isEligibleForDescribeFirstResultSet('CREATE TABLE t (id INT)')).toBe(false);
      expect(isEligibleForDescribeFirstResultSet('ALTER TABLE t ADD col INT')).toBe(false);
      expect(isEligibleForDescribeFirstResultSet('TRUNCATE TABLE t')).toBe(false);
    });

    it('returns false for multiple statements or batch separators', () => {
      expect(isEligibleForDescribeFirstResultSet('SELECT 1; SELECT 2')).toBe(false);
      expect(isEligibleForDescribeFirstResultSet('SELECT 1; DROP TABLE t;')).toBe(false);
      expect(isEligibleForDescribeFirstResultSet('SELECT 1\nGO\nSELECT 2')).toBe(false);
    });

    it('returns false for empty or non-string inputs', () => {
      expect(isEligibleForDescribeFirstResultSet('')).toBe(false);
      expect(isEligibleForDescribeFirstResultSet('   ')).toBe(false);
      const notAString: unknown = null;
      expect(isEligibleForDescribeFirstResultSet(notAString as string)).toBe(false);
    });
  });

  describe('buildEditabilityContext', () => {
    let adapter: MSSQLAdapter;
    let getPrimaryKeysSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      adapter = new MSSQLAdapter();
      getPrimaryKeysSpy = vi.spyOn(adapter, 'getPrimaryKeys');
    });

    it('marks fields editable when sole PK column is in the result set', async () => {
      getPrimaryKeysSpy.mockResolvedValue(['id']);

      const fields: FieldInfo[] = [field('id'), field('name'), field('email')];

      const ctx = await adapter.buildEditabilityContext(fields, 'TestDb');

      expect(ctx.canEdit).toBe(true);
      expect(ctx.canInsert).toBe(true);
      expect(ctx.isJoinQuery).toBe(false);
      expect(ctx.tables['users']).toEqual({
        database: 'dbo',
        pkColumns: ['id'],
        pkInResult: true
      });

      expect(fields.find(f => f.name === 'id')!.isPrimaryKey).toBe(true);
      expect(fields.find(f => f.name === 'id')!.isEditable).toBe(true);
      expect(fields.find(f => f.name === 'name')!.isEditable).toBe(true);
      expect(fields.find(f => f.name === 'email')!.isEditable).toBe(true);
    });

    it('marks all fields not editable when PK column is missing from result set', async () => {
      getPrimaryKeysSpy.mockResolvedValue(['id']);

      const fields: FieldInfo[] = [field('name'), field('email')];

      const ctx = await adapter.buildEditabilityContext(fields, 'TestDb');

      expect(ctx.canEdit).toBe(false);
      expect(ctx.canInsert).toBe(false);
      expect(ctx.tables['users'].pkInResult).toBe(false);
      expect(fields[0].isEditable).toBe(false);
      expect(fields[1].isEditable).toBe(false);
    });

    it('handles composite primary keys requiring all PK columns to be present', async () => {
      getPrimaryKeysSpy.mockResolvedValue(['order_id', 'line_no']);

      // Only order_id present (missing line_no)
      const fieldsPartial: FieldInfo[] = [
        field('order_id', { orgTable: 'order_lines' }),
        field('qty', { orgTable: 'order_lines' })
      ];

      const ctxPartial = await adapter.buildEditabilityContext(fieldsPartial, 'TestDb');
      expect(ctxPartial.canEdit).toBe(false);
      expect(ctxPartial.tables['order_lines'].pkInResult).toBe(false);
      expect(fieldsPartial.every(f => f.isEditable === false)).toBe(true);

      // Both PK columns present
      const fieldsFull: FieldInfo[] = [
        field('order_id', { orgTable: 'order_lines' }),
        field('line_no', { orgTable: 'order_lines' }),
        field('qty', { orgTable: 'order_lines' })
      ];

      const ctxFull = await adapter.buildEditabilityContext(fieldsFull, 'TestDb');
      expect(ctxFull.canEdit).toBe(true);
      expect(ctxFull.tables['order_lines'].pkInResult).toBe(true);
      expect(fieldsFull.every(f => f.isEditable === true)).toBe(true);
      expect(fieldsFull.find(f => f.name === 'order_id')!.isPrimaryKey).toBe(true);
      expect(fieldsFull.find(f => f.name === 'line_no')!.isPrimaryKey).toBe(true);
    });

    it('identifies join queries across multiple tables', async () => {
      getPrimaryKeysSpy.mockImplementation(async (_db: string, table: string) => {
        if (table === 'users') return ['id'];
        if (table === 'orders') return ['order_id'];
        return [];
      });

      const fields: FieldInfo[] = [
        field('id', { orgTable: 'users' }),
        field('name', { orgTable: 'users' }),
        field('order_id', { orgTable: 'orders' }),
        field('total', { orgTable: 'orders' })
      ];

      const ctx = await adapter.buildEditabilityContext(fields, 'TestDb');

      expect(ctx.isJoinQuery).toBe(true);
      expect(ctx.canEdit).toBe(true);
      expect(ctx.tables['users'].pkInResult).toBe(true);
      expect(ctx.tables['orders'].pkInResult).toBe(true);
    });

    it('preserves non-editable flag on computed, identity, and rowversion columns', async () => {
      getPrimaryKeysSpy.mockResolvedValue(['id']);

      const fields: FieldInfo[] = [
        field('id'),
        field('name'),
        field('computed_val', { isEditable: false }),
        field('row_version', { isEditable: false, type: 'ROWVERSION' }),
        field('calc_col', { isExpression: true })
      ];

      const ctx = await adapter.buildEditabilityContext(fields, 'TestDb');

      expect(ctx.canEdit).toBe(true);
      expect(fields.find(f => f.name === 'id')!.isEditable).toBe(true);
      expect(fields.find(f => f.name === 'name')!.isEditable).toBe(true);
      expect(fields.find(f => f.name === 'computed_val')!.isEditable).toBe(false);
      expect(fields.find(f => f.name === 'row_version')!.isEditable).toBe(false);
      expect(fields.find(f => f.name === 'calc_col')!.isEditable).toBe(false);
    });

    it('triggers describe enrichment if fields lack origin and lastQuerySql is eligible', async () => {
      const describeSpy = vi.spyOn(adapter, 'describeFirstResultSet').mockResolvedValue([
        {
          column_ordinal: 1,
          name: 'id',
          is_hidden: false,
          is_nullable: false,
          source_schema: 'dbo',
          source_database: null,
          source_table: 'users',
          source_column: 'id',
          is_identity_column: false,
          is_computed_column: false,
          is_part_of_unique_key: true,
          is_updateable: true,
          system_type_name: 'int'
        },
        {
          column_ordinal: 2,
          name: 'name',
          is_hidden: false,
          is_nullable: true,
          source_schema: 'dbo',
          source_database: null,
          source_table: 'users',
          source_column: 'name',
          is_identity_column: false,
          is_computed_column: false,
          is_part_of_unique_key: false,
          is_updateable: true,
          system_type_name: 'nvarchar(50)'
        }
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);

      // Simulate adapter just ran this query
      adapter.lastQuerySql = 'SELECT id, name FROM users';

      const fieldsWithoutOrigin: FieldInfo[] = [
        { name: 'id', type: 'INT', nullable: false },
        { name: 'name', type: 'NVARCHAR', nullable: true }
      ];

      const ctx = await adapter.buildEditabilityContext(fieldsWithoutOrigin, 'TestDb');

      expect(describeSpy).toHaveBeenCalledWith('SELECT id, name FROM users', 'TestDb');
      expect(fieldsWithoutOrigin[0].orgTable).toBe('users');
      expect(fieldsWithoutOrigin[0].orgName).toBe('id');
      expect(fieldsWithoutOrigin[1].orgTable).toBe('users');
      expect(fieldsWithoutOrigin[1].orgName).toBe('name');
      expect(ctx.canEdit).toBe(true);
      expect(fieldsWithoutOrigin[0].isEditable).toBe(true);
      expect(fieldsWithoutOrigin[1].isEditable).toBe(true);
    });

    it('describes the SQL it is handed, not whatever query ran last on the adapter', async () => {
      // A concurrent metadata query overwrites the adapter-wide lastQuerySql between the user's
      // query finishing and the editability lookup: the grid then opened read-only, or (for an
      // equally wide result) with another query's origin metadata.
      const describeSpy = vi.spyOn(adapter, 'describeFirstResultSet').mockResolvedValue([
        {
          column_ordinal: 1,
          name: 'id',
          is_hidden: false,
          is_nullable: false,
          source_schema: 'safe',
          source_database: null,
          source_table: 'items',
          source_column: 'id',
          is_identity_column: false,
          is_computed_column: false,
          is_part_of_unique_key: true,
          is_updateable: true,
          system_type_name: 'int'
        }
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      adapter.lastQuerySql = 'SELECT name FROM sys.schemas';

      const fields: FieldInfo[] = [{ name: 'id', type: 'INT', nullable: false }];
      const ctx = await adapter.buildEditabilityContext(
        fields,
        'TestDb',
        'SELECT TOP 200 * FROM [safe].[items];'
      );

      expect(describeSpy).toHaveBeenCalledWith('SELECT TOP 200 * FROM [safe].[items];', 'TestDb');
      expect(fields[0].orgTable).toBe('items');
      expect(ctx.canEdit).toBe(true);
    });

    it('treats columns that resolve to another database (a cross-database synonym) as not editable', async () => {
      // describe reports the real source: UPDATE [dbo].[aux_note] run in the CURRENT database would
      // miss (Msg 208) or, worse, hit a same-named table that lives there.
      vi.spyOn(adapter, 'describeFirstResultSet').mockResolvedValue([
        {
          column_ordinal: 1,
          name: 'id',
          is_hidden: false,
          is_nullable: false,
          source_database: 'darang_aux',
          source_schema: 'dbo',
          source_table: 'aux_note',
          source_column: 'id',
          is_identity_column: false,
          is_computed_column: false,
          is_part_of_unique_key: true,
          is_updateable: true,
          system_type_name: 'int'
        }
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      const fields: FieldInfo[] = [{ name: 'id', type: 'INT', nullable: false }];

      const ctx = await adapter.buildEditabilityContext(
        fields,
        'darang_main',
        'SELECT * FROM [app].[aux_note];'
      );

      expect(ctx.canEdit).toBe(false);
      expect(ctx.canInsert).toBe(false);
      expect(fields[0].isEditable).toBe(false);
    });

    it('still edits when the described source database is the current one (any case)', async () => {
      vi.spyOn(adapter, 'describeFirstResultSet').mockResolvedValue([
        {
          column_ordinal: 1,
          name: 'id',
          is_hidden: false,
          is_nullable: false,
          source_database: 'DARANG_MAIN',
          source_schema: 'dbo',
          source_table: 'users',
          source_column: 'id',
          is_identity_column: false,
          is_computed_column: false,
          is_part_of_unique_key: true,
          is_updateable: true,
          system_type_name: 'int'
        }
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      const fields: FieldInfo[] = [{ name: 'id', type: 'INT', nullable: false }];
      const ctx = await adapter.buildEditabilityContext(
        fields,
        'darang_main',
        'SELECT * FROM dbo.users;'
      );
      expect(ctx.canEdit).toBe(true);
    });

    it('flags columns that have a DEFAULT so a new row can leave them to the database', async () => {
      getPrimaryKeysSpy.mockResolvedValue(['gid']);
      vi.spyOn(adapter, 'getColumns').mockResolvedValue([
        col('gid', 'UNIQUEIDENTIFIER', { defaultValue: '(newsequentialid())' }),
        col('title', 'NVARCHAR(100)'),
        col('status', 'VARCHAR(20)', {
          defaultConstraintName: 'DF_status',
          defaultValue: "('new')"
        })
      ]);
      const fields: FieldInfo[] = [
        field('gid', { orgTable: 'guid_pk', database: 'safe' }),
        field('title', { orgTable: 'guid_pk', database: 'safe' }),
        field('status', { orgTable: 'guid_pk', database: 'safe' })
      ];
      await adapter.buildEditabilityContext(fields, 'TestDb');
      expect(fields.map(f => f.hasDefault ?? false)).toEqual([true, false, true]);
    });

    it('makes a table read-only when a primary key column cannot be matched exactly', async () => {
      // datetime2(7) keys 100 ns apart reach the client as the same millisecond Date, so an UPDATE
      // ... WHERE at = @p changed a different row than the one edited.
      getPrimaryKeysSpy.mockResolvedValue(['at']);
      const fields: FieldInfo[] = [
        field('at', {
          orgTable: 'dt_pk',
          database: 'safe',
          isLossy: true,
          lossyReason: 'Sub-millisecond digits (scale > 3) are lost in JavaScript Date'
        }),
        field('v', { orgTable: 'dt_pk', database: 'safe' })
      ];

      const ctx = await adapter.buildEditabilityContext(fields, 'TestDb');

      expect(ctx.canEdit).toBe(false);
      expect(ctx.canInsert).toBe(false);
      expect(ctx.tables['dt_pk'].pkInResult).toBe(false);
      expect(ctx.tables['dt_pk'].readOnlyReason).toMatch(/"at" cannot be matched exactly/);
      expect(fields.every(f => f.isEditable === false)).toBe(true);
    });

    it('matches the lossy key column whatever its case', async () => {
      getPrimaryKeysSpy.mockResolvedValue(['CreatedAt']);
      const fields: FieldInfo[] = [
        field('createdat', { orgTable: 'dt_pk', database: 'safe', isLossy: true }),
        field('v', { orgTable: 'dt_pk', database: 'safe' })
      ];
      const ctx = await adapter.buildEditabilityContext(fields, 'TestDb');
      expect(ctx.tables['dt_pk'].readOnlyReason).toMatch(/cannot be matched exactly/);
    });

    it('keeps editing a table whose lossy column is not part of the key', async () => {
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      const fields: FieldInfo[] = [
        field('id', { orgTable: 'events', database: 'dbo' }),
        field('at', { orgTable: 'events', database: 'dbo', isLossy: true })
      ];
      const ctx = await adapter.buildEditabilityContext(fields, 'TestDb');
      expect(ctx.canEdit).toBe(true);
      expect(ctx.tables['events'].pkInResult).toBe(true);
    });

    it('falls back to read-only gracefully when describeFirstResultSet or getPrimaryKeys throws', async () => {
      adapter.lastQuerySql = 'SELECT id FROM users';
      vi.spyOn(adapter, 'describeFirstResultSet').mockRejectedValue(new Error('Describe failed'));

      const fieldsWithoutOrigin: FieldInfo[] = [{ name: 'id', type: 'INT', nullable: false }];

      const ctx = await adapter.buildEditabilityContext(fieldsWithoutOrigin, 'TestDb');

      expect(ctx.canEdit).toBe(false);
      expect(fieldsWithoutOrigin[0].isEditable).toBe(false);
    });
  });

  describe('updateRow', () => {
    let adapter: MSSQLAdapter;
    let querySpy: ReturnType<typeof vi.spyOn>;
    let getColumnsSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      adapter = new MSSQLAdapter();
      querySpy = vi.spyOn(adapter, 'query').mockResolvedValue(mockQueryResult([], 1));
      getColumnsSpy = vi
        .spyOn(adapter, 'getColumns')
        .mockResolvedValue([
          col('id', 'INT', { isPrimaryKey: true }),
          col('email', 'VARCHAR(100)'),
          col('name', 'NVARCHAR(50)')
        ]);
    });

    it('refuses to write text a VARCHAR column would silently turn into question marks', async () => {
      querySpy.mockImplementation(async (sql: string) =>
        /AS lossy/.test(sql) ? mockQueryResult([{ lossy: 1 }]) : mockQueryResult([], 1)
      );
      await expect(
        adapter.updateRow('testdb', 'users', { id: 1 }, { email: '日本語 😀' })
      ).rejects.toThrow(/"email".*VARCHAR.*cannot store/i);
      // the UPDATE itself never ran
      expect(
        (querySpy.mock.calls as unknown as [string][]).some(c => /^UPDATE/.test(String(c[0])))
      ).toBe(false);
    });

    it('lets non-ASCII text into a VARCHAR column when it survives, and into NVARCHAR without asking', async () => {
      querySpy.mockImplementation(async (sql: string) =>
        /AS lossy/.test(sql) ? mockQueryResult([{ lossy: 0 }]) : mockQueryResult([], 1)
      );
      await adapter.updateRow('testdb', 'users', { id: 1 }, { email: 'Ünï' });
      expect(
        (querySpy.mock.calls as unknown as [string][]).some(c => /^UPDATE/.test(String(c[0])))
      ).toBe(true);

      querySpy.mockClear();
      await adapter.updateRow('testdb', 'users', { id: 1 }, { name: '日本語 😀' });
      expect(
        (querySpy.mock.calls as unknown as [string][]).filter(c => /AS lossy/.test(String(c[0])))
      ).toHaveLength(0);
    });

    it('finds the column whatever case the edit names it in (SQL Server names are case-insensitive)', async () => {
      // `Payload` is the catalog's `payload`: without the lookup the NULL went out untyped (Msg 257) and
      // the code-page check for `Email` was skipped, so `?` would have been stored.
      getColumnsSpy.mockResolvedValue([
        col('id', 'INT', { isPrimaryKey: true }),
        col('payload', 'VARBINARY(MAX)'),
        col('email', 'VARCHAR(100)')
      ]);
      await adapter.updateRow('testdb', 'users', { ID: 1 }, { Payload: null });
      const opts = querySpy.mock.calls[0][7] as { paramTypes: (string | undefined)[] };
      expect(opts.paramTypes).toEqual(['VARBINARY(MAX)', 'INT']);

      querySpy.mockClear();
      querySpy.mockImplementation(async (sql: string) =>
        /AS lossy/.test(sql) ? mockQueryResult([{ lossy: 1 }]) : mockQueryResult([], 1)
      );
      await expect(
        adapter.updateRow('testdb', 'users', { id: 1 }, { Email: '日本語' })
      ).rejects.toThrow(/cannot store/i);
    });

    it('does not spend a round trip on plain ASCII text', async () => {
      await adapter.updateRow('testdb', 'users', { id: 1 }, { email: 'plain@example.test' });
      expect(querySpy).toHaveBeenCalledTimes(1);
    });

    it("binds a NULL with the column's declared type so a varbinary column accepts it", async () => {
      // An untyped NULL goes out as nvarchar, and SQL Server refuses nvarchar -> varbinary (Msg 257).
      getColumnsSpy.mockResolvedValue([
        col('id', 'INT', { isPrimaryKey: true }),
        col('payload', 'VARBINARY(MAX)'),
        col('name', 'NVARCHAR(50)')
      ]);
      await adapter.updateRow('testdb', 'users', { id: 1 }, { payload: null, name: 'Bob' });
      const opts = querySpy.mock.calls[0][7] as { paramTypes: (string | undefined)[] };
      expect(opts.paramTypes).toEqual(['VARBINARY(MAX)', undefined, 'INT']);
    });

    it('stores hex text typed into a binary column as bytes, not as a string SQL Server refuses', async () => {
      getColumnsSpy.mockResolvedValue([
        col('id', 'INT', { isPrimaryKey: true }),
        col('payload', 'VARBINARY(MAX)'),
        col('note', 'NVARCHAR(50)')
      ]);
      await adapter.updateRow('testdb', 'users', { id: 1 }, { payload: '0xCAFE', note: '0xCAFE' });
      const params = querySpy.mock.calls[0][1] as unknown[];
      expect(Buffer.isBuffer(params[0])).toBe(true);
      expect((params[0] as Buffer).toString('hex')).toBe('cafe');
      // the same text in a text column stays text
      expect(params[1]).toBe('0xCAFE');
    });

    it('throws when pkValues is empty', async () => {
      await expect(adapter.updateRow('testdb', 'users', {}, { name: 'Bob' })).rejects.toThrow(
        'Cannot update row: no primary key values provided for testdb.users'
      );
      expect(querySpy).not.toHaveBeenCalled();
    });

    it('returns { affectedRows: 0 } immediately when columnValues is empty', async () => {
      const res = await adapter.updateRow('testdb', 'users', { id: 1 }, {});
      expect(res).toEqual({ affectedRows: 0 });
      expect(querySpy).not.toHaveBeenCalled();
    });

    it('builds UPDATE query, binds SET with undefined paramTypes, and WHERE with declared types', async () => {
      const res = await adapter.updateRow(
        'testdb',
        'users',
        { id: 42 },
        { name: 'Alice', email: 'alice@test.com' }
      );

      expect(res).toEqual({ affectedRows: 1 });
      expect(getColumnsSpy).toHaveBeenCalledWith('testdb', 'users', 'dbo');
      expect(querySpy).toHaveBeenCalledTimes(1);

      const [sql, params, db, , , , , opts] = querySpy.mock.calls[0];
      expect(sql).toBe(
        'UPDATE [dbo].[users] SET [name] = @__p1, [email] = @__p2 WHERE [id] = @__p3'
      );
      expect(params).toEqual(['Alice', 'alice@test.com', 42]);
      expect(db).toBe('testdb');
      expect(opts).toEqual({
        paramTypes: [undefined, undefined, 'INT']
      });
    });

    it('handles composite primary keys and passes all declared PK types in paramTypes', async () => {
      getColumnsSpy.mockResolvedValue([
        col('tenant_id', 'VARCHAR(50)', { isPrimaryKey: true }),
        col('user_id', 'BIGINT', { isPrimaryKey: true }),
        col('role', 'NVARCHAR(20)')
      ]);

      await adapter.updateRow(
        'testdb',
        'members',
        { tenant_id: 'ten_123', user_id: 99 },
        { role: 'admin' }
      );

      const [sql, params, , , , , , opts] = querySpy.mock.calls[0];
      expect(sql).toBe(
        'UPDATE [dbo].[members] SET [role] = @__p1 WHERE [tenant_id] = @__p2 AND [user_id] = @__p3'
      );
      expect(params).toEqual(['admin', 'ten_123', 99]);
      expect(opts).toEqual({
        paramTypes: [undefined, 'VARCHAR(50)', 'BIGINT']
      });
    });

    it('resolves schema and physical database when database contains db::schema', async () => {
      await adapter.updateRow('MainDb::custom_schema', 'accounts', { id: 10 }, { name: 'Corp' });

      expect(getColumnsSpy).toHaveBeenCalledWith(
        'MainDb::custom_schema',
        'accounts',
        'custom_schema'
      );
      const [sql, , db] = querySpy.mock.calls[0];
      expect(sql).toContain('UPDATE [custom_schema].[accounts] SET');
      expect(db).toBe('MainDb');
    });

    it('quotes identifiers containing special characters or spaces', async () => {
      getColumnsSpy.mockResolvedValue([
        col('user id', 'INT', { isPrimaryKey: true }),
        col('full name', 'NVARCHAR(100)')
      ]);

      await adapter.updateRow('testdb', 'user table', { 'user id': 1 }, { 'full name': 'Jane' });

      const [sql] = querySpy.mock.calls[0];
      expect(sql).toBe('UPDATE [dbo].[user table] SET [full name] = @__p1 WHERE [user id] = @__p2');
    });

    it('returns { affectedRows: 0 } without error when 0 rows are affected (e.g. INSTEAD OF trigger or row not found)', async () => {
      querySpy.mockResolvedValue(mockQueryResult([], 0));

      const res = await adapter.updateRow('testdb', 'users', { id: 999 }, { name: 'Nobody' });
      expect(res).toEqual({ affectedRows: 0 });
    });

    it('ignores Elasticsearch OCC options', async () => {
      const res = await adapter.updateRow(
        'testdb',
        'users',
        { id: 1 },
        { name: 'Alice' },
        { seqNo: 12, primaryTerm: 3 }
      );
      expect(res).toEqual({ affectedRows: 1 });
    });
  });

  describe('deleteRow', () => {
    let adapter: MSSQLAdapter;
    let querySpy: ReturnType<typeof vi.spyOn>;
    let getColumnsSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      adapter = new MSSQLAdapter();
      querySpy = vi.spyOn(adapter, 'query').mockResolvedValue(mockQueryResult([], 1));
      getColumnsSpy = vi
        .spyOn(adapter, 'getColumns')
        .mockResolvedValue([col('id', 'INT', { isPrimaryKey: true })]);
    });

    it('throws when pkValues is empty', async () => {
      await expect(adapter.deleteRow('testdb', 'users', {})).rejects.toThrow(
        'Cannot delete row: no primary key values provided for testdb.users'
      );
      expect(querySpy).not.toHaveBeenCalled();
    });

    it('builds DELETE query, binds WHERE with declared types', async () => {
      const res = await adapter.deleteRow('testdb', 'users', { id: 7 });

      expect(res).toEqual({ affectedRows: 1 });
      expect(getColumnsSpy).toHaveBeenCalledWith('testdb', 'users', 'dbo');
      expect(querySpy).toHaveBeenCalledTimes(1);

      const [sql, params, db, , , , , opts] = querySpy.mock.calls[0];
      expect(sql).toBe('DELETE FROM [dbo].[users] WHERE [id] = @__p1');
      expect(params).toEqual([7]);
      expect(db).toBe('testdb');
      expect(opts).toEqual({
        paramTypes: ['INT']
      });
    });

    it('handles composite primary keys in WHERE clause', async () => {
      getColumnsSpy.mockResolvedValue([
        col('dept_id', 'SMALLINT', { isPrimaryKey: true }),
        col('emp_code', 'CHAR(5)', { isPrimaryKey: true })
      ]);

      await adapter.deleteRow('testdb', 'employees', { dept_id: 10, emp_code: 'E001' });

      const [sql, params, , , , , , opts] = querySpy.mock.calls[0];
      expect(sql).toBe(
        'DELETE FROM [dbo].[employees] WHERE [dept_id] = @__p1 AND [emp_code] = @__p2'
      );
      expect(params).toEqual([10, 'E001']);
      expect(opts).toEqual({
        paramTypes: ['SMALLINT', 'CHAR(5)']
      });
    });

    it('resolves schema and physical database when database contains db::schema', async () => {
      await adapter.deleteRow('InventoryDb::parts', 'catalogs', { id: 5 });

      expect(getColumnsSpy).toHaveBeenCalledWith('InventoryDb::parts', 'catalogs', 'parts');
      const [sql, , db] = querySpy.mock.calls[0];
      expect(sql).toBe('DELETE FROM [parts].[catalogs] WHERE [id] = @__p1');
      expect(db).toBe('InventoryDb');
    });

    it('returns { affectedRows: 0 } without error when 0 rows are affected', async () => {
      querySpy.mockResolvedValue(mockQueryResult([], 0));

      const res = await adapter.deleteRow('testdb', 'users', { id: 999 });
      expect(res).toEqual({ affectedRows: 0 });
    });

    it('ignores Elasticsearch OCC options', async () => {
      const res = await adapter.deleteRow(
        'testdb',
        'users',
        { id: 1 },
        { seqNo: 5, primaryTerm: 1 }
      );
      expect(res).toEqual({ affectedRows: 1 });
    });
  });

  describe('insertRow', () => {
    let adapter: MSSQLAdapter;
    let querySpy: ReturnType<typeof vi.spyOn>;
    let getColumnsSpy: ReturnType<typeof vi.spyOn>;
    let getPrimaryKeysSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      adapter = new MSSQLAdapter();
      querySpy = vi.spyOn(adapter, 'query').mockResolvedValue(mockQueryResult([{ id: 42 }], 1));
      getColumnsSpy = vi
        .spyOn(adapter, 'getColumns')
        .mockResolvedValue([
          col('id', 'INT', { isPrimaryKey: true, isAutoIncrement: true }),
          col('name', 'NVARCHAR(100)'),
          col('status', 'VARCHAR(20)')
        ]);
      getPrimaryKeysSpy = vi.spyOn(adapter, 'getPrimaryKeys').mockResolvedValue(['id']);
    });

    it("binds every NULL with its column's declared type (an untyped NULL into varbinary is Msg 257)", async () => {
      getColumnsSpy.mockResolvedValue([
        col('id', 'INT', { isPrimaryKey: true, isAutoIncrement: true }),
        col('name', 'NVARCHAR(100)'),
        col('payload', 'VARBINARY(MAX)'),
        col('doc', 'XML')
      ]);
      await adapter.insertRow('testdb', 'users', { name: 'Alice', payload: null, doc: null });
      const call = querySpy.mock.calls[0] as unknown as [
        string,
        unknown[],
        string,
        unknown,
        unknown,
        unknown,
        unknown,
        { paramTypes: (string | undefined)[] }
      ];
      expect(call[1]).toEqual(['Alice', null, null]);
      // xml stays untyped: tedious cannot bind an xml parameter, and nvarchar NULL converts to it
      expect(call[7].paramTypes).toEqual([undefined, 'VARBINARY(MAX)', undefined]);
    });

    it('refuses to insert text a VARCHAR column would silently turn into question marks', async () => {
      querySpy.mockImplementation(async (sql: string) =>
        /AS lossy/.test(sql) ? mockQueryResult([{ lossy: 1 }]) : mockQueryResult([{ id: 42 }], 1)
      );
      await expect(
        adapter.insertRow('testdb', 'users', { name: 'ok', status: '日本語' })
      ).rejects.toThrow(/"status".*VARCHAR.*cannot store/i);
      expect(
        (querySpy.mock.calls as unknown as [string][]).some(c => /INSERT INTO/.test(String(c[0])))
      ).toBe(false);
    });

    it('standard insert with identity column omits identity from INSERT and uses @out table variable', async () => {
      const res = await adapter.insertRow('testdb', 'users', {
        id: undefined,
        name: 'Alice',
        status: 'active'
      });

      expect(res).toEqual({ affectedRows: 1, insertId: 42 });
      expect(getColumnsSpy).toHaveBeenCalledWith('testdb', 'users', 'dbo');
      expect(getPrimaryKeysSpy).toHaveBeenCalledWith('testdb', 'users', 'dbo');
      expect(querySpy).toHaveBeenCalledTimes(1);

      const [sql, params, db] = querySpy.mock.calls[0];
      expect(sql).toBe(
        [
          'DECLARE @out TABLE ([id] INT);',
          'INSERT INTO [dbo].[users] ([name], [status]) OUTPUT INSERTED.[id] INTO @out VALUES (@__p1, @__p2);',
          'SELECT * FROM @out;'
        ].join('\n')
      );
      expect(params).toEqual(['Alice', 'active']);
      expect(db).toBe('testdb');
    });

    it('omits identity column when passed as null without SET IDENTITY_INSERT', async () => {
      const res = await adapter.insertRow('testdb', 'users', {
        id: null,
        name: 'AutoId'
      });

      expect(res).toEqual({ affectedRows: 1, insertId: 42 });
      const [sql, params] = querySpy.mock.calls[0];
      expect(sql).not.toContain('SET IDENTITY_INSERT');
      expect(sql).toContain(
        'INSERT INTO [dbo].[users] ([name]) OUTPUT INSERTED.[id] INTO @out VALUES (@__p1);'
      );
      expect(params).toEqual(['AutoId']);
    });

    it('explicit identity value wraps request with SET IDENTITY_INSERT ON / OFF', async () => {
      querySpy.mockResolvedValue(mockQueryResult([{ id: 100 }], 1));

      const res = await adapter.insertRow('testdb', 'users', {
        id: 100,
        name: 'ManualId'
      });

      expect(res).toEqual({ affectedRows: 1, insertId: 100 });
      const [sql, params] = querySpy.mock.calls[0];
      expect(sql).toBe(
        [
          'SET IDENTITY_INSERT [dbo].[users] ON;',
          'BEGIN TRY',
          'DECLARE @out TABLE ([id] INT);',
          'INSERT INTO [dbo].[users] ([id], [name]) OUTPUT INSERTED.[id] INTO @out VALUES (@__p1, @__p2);',
          'SELECT * FROM @out;',
          'END TRY',
          'BEGIN CATCH',
          '  SET IDENTITY_INSERT [dbo].[users] OFF;',
          '  THROW;',
          'END CATCH;',
          'SET IDENTITY_INSERT [dbo].[users] OFF;'
        ].join('\n')
      );
      expect(params).toEqual([100, 'ManualId']);
    });

    it('propagates a failed insert with an explicit identity value instead of swallowing it', async () => {
      // The TRY/CATCH scaffolding exists to guarantee SET IDENTITY_INSERT OFF runs even when the
      // INSERT itself fails (e.g. a constraint violation) — it must re-throw, never suppress, the
      // original error, or the caller would see a false success.
      const dbError = new Error('Violation of PRIMARY KEY constraint');
      querySpy.mockRejectedValue(dbError);

      await expect(
        adapter.insertRow('testdb', 'users', { id: 100, name: 'ManualId' })
      ).rejects.toThrow('Violation of PRIMARY KEY constraint');
    });

    it('omits generated / computed columns even if passed in columnValues', async () => {
      getColumnsSpy.mockResolvedValue([
        col('id', 'INT', { isPrimaryKey: true, isAutoIncrement: true }),
        col('price', 'DECIMAL(10,2)'),
        col('tax', 'DECIMAL(10,2)', { isGenerated: true })
      ]);

      await adapter.insertRow('testdb', 'products', {
        price: 50.0,
        tax: 5.0
      });

      const [sql, params] = querySpy.mock.calls[0];
      expect(sql).toContain('INSERT INTO [dbo].[products] ([price])');
      expect(params).toEqual([50.0]);
    });

    it('omits rowversion and timestamp columns even if passed in columnValues', async () => {
      getColumnsSpy.mockResolvedValue([
        col('id', 'INT', { isPrimaryKey: true, isAutoIncrement: true }),
        col('title', 'NVARCHAR(100)'),
        col('rv', 'ROWVERSION'),
        col('ts', 'timestamp')
      ]);

      await adapter.insertRow('testdb', 'docs', {
        title: 'Report',
        rv: Buffer.from([1, 2, 3]),
        ts: '0x123'
      });

      const [sql, params] = querySpy.mock.calls[0];
      expect(sql).toContain('INSERT INTO [dbo].[docs] ([title])');
      expect(params).toEqual(['Report']);
    });

    it('handles composite primary keys: captures in @out, leaves insertId undefined', async () => {
      getColumnsSpy.mockResolvedValue([
        col('order_id', 'INT', { isPrimaryKey: true }),
        col('item_id', 'INT', { isPrimaryKey: true }),
        col('qty', 'INT')
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['order_id', 'item_id']);
      querySpy.mockResolvedValue(mockQueryResult([{ order_id: 1, item_id: 2 }], 1));

      const res = await adapter.insertRow('testdb', 'order_items', {
        order_id: 1,
        item_id: 2,
        qty: 5
      });

      expect(res).toEqual({ affectedRows: 1, insertId: undefined });
      const [sql, params] = querySpy.mock.calls[0];
      expect(sql).toBe(
        [
          'DECLARE @out TABLE ([order_id] INT, [item_id] INT);',
          'INSERT INTO [dbo].[order_items] ([order_id], [item_id], [qty]) OUTPUT INSERTED.[order_id], INSERTED.[item_id] INTO @out VALUES (@__p1, @__p2, @__p3);',
          'SELECT * FROM @out;'
        ].join('\n')
      );
      expect(params).toEqual([1, 2, 5]);
    });

    it('handles string/GUID primary keys returning string insertId', async () => {
      getColumnsSpy.mockResolvedValue([
        col('id', 'UNIQUEIDENTIFIER', { isPrimaryKey: true }),
        col('label', 'NVARCHAR(50)')
      ]);
      getPrimaryKeysSpy.mockResolvedValue(['id']);
      querySpy.mockResolvedValue(
        mockQueryResult([{ id: '9E0D48DE-1070-4C9D-9988-82E5AE8DA331' }], 1)
      );

      const res = await adapter.insertRow('testdb', 'nodes', {
        id: '9E0D48DE-1070-4C9D-9988-82E5AE8DA331',
        label: 'Node1'
      });

      expect(res).toEqual({
        affectedRows: 1,
        insertId: '9E0D48DE-1070-4C9D-9988-82E5AE8DA331'
      });
    });

    it('converts numeric string and bigint primary keys to number', async () => {
      querySpy.mockResolvedValueOnce(mockQueryResult([{ id: '12345' }], 1));

      const res1 = await adapter.insertRow('testdb', 'users', { name: 'NumStr' });
      expect(res1.insertId).toBe(12345);

      querySpy.mockResolvedValueOnce(
        mockQueryResult([{ id: BigInt(987654321) as unknown as number }], 1)
      );

      const res2 = await adapter.insertRow('testdb', 'users', { name: 'BigIntVal' });
      expect(res2.insertId).toBe(987654321);
    });

    it('handles tables without primary keys: plain INSERT, no @out table variable, insertId undefined', async () => {
      getColumnsSpy.mockResolvedValue([
        col('log_time', 'DATETIME2'),
        col('message', 'NVARCHAR(MAX)')
      ]);
      getPrimaryKeysSpy.mockResolvedValue([]);
      querySpy.mockResolvedValue(mockQueryResult([], 1));

      const res = await adapter.insertRow('testdb', 'logs', {
        log_time: '2026-09-27',
        message: 'Info log'
      });

      expect(res).toEqual({ affectedRows: 1, insertId: undefined });
      const [sql, params] = querySpy.mock.calls[0];
      expect(sql).toBe('INSERT INTO [dbo].[logs] ([log_time], [message]) VALUES (@__p1, @__p2);');
      expect(sql).not.toContain('@out');
      expect(sql).not.toContain('OUTPUT');
      expect(params).toEqual(['2026-09-27', 'Info log']);
    });

    it('generates DEFAULT VALUES when columnValues is empty or all columns omitted', async () => {
      // With PK:
      const res = await adapter.insertRow('testdb', 'users', {});
      expect(res).toEqual({ affectedRows: 1, insertId: 42 });

      const [sql1, params1] = querySpy.mock.calls[0];
      expect(sql1).toBe(
        [
          'DECLARE @out TABLE ([id] INT);',
          'INSERT INTO [dbo].[users] OUTPUT INSERTED.[id] INTO @out DEFAULT VALUES;',
          'SELECT * FROM @out;'
        ].join('\n')
      );
      expect(params1).toEqual([]);

      // Without PK:
      getPrimaryKeysSpy.mockResolvedValue([]);
      querySpy.mockResolvedValue(mockQueryResult([], 1));

      await adapter.insertRow('testdb', 'logs', {});
      const [sql2, params2] = querySpy.mock.calls[1];
      expect(sql2).toBe('INSERT INTO [dbo].[logs] DEFAULT VALUES;');
      expect(params2).toEqual([]);
    });

    it('resolves schema and physical database when database contains db::schema', async () => {
      await adapter.insertRow('InventoryDb::custom_schema', 'items', {
        name: 'Gear'
      });

      expect(getColumnsSpy).toHaveBeenCalledWith(
        'InventoryDb::custom_schema',
        'items',
        'custom_schema'
      );
      expect(getPrimaryKeysSpy).toHaveBeenCalledWith(
        'InventoryDb::custom_schema',
        'items',
        'custom_schema'
      );
      const [sql, , db] = querySpy.mock.calls[0];
      expect(sql).toContain('[custom_schema].[items]');
      expect(db).toBe('InventoryDb');
    });

    it('handles INSTEAD OF triggers reporting affectedRows 0 while row is captured in @out', async () => {
      querySpy.mockResolvedValue(mockQueryResult([{ id: 50 }], 0));

      const res = await adapter.insertRow('testdb', 'users', { name: 'Triggered' });
      expect(res).toEqual({ affectedRows: 0, insertId: 50 });
    });
  });

  describe('describeFirstResultSet', () => {
    it('asks the server every time, so a column added by ALTER TABLE shows up on the next run', async () => {
      const adapter = new MSSQLAdapter();
      const q = vi
        .spyOn(adapter, 'query')
        .mockResolvedValueOnce(mockQueryResult([{ column_ordinal: 1, name: 'id' }]))
        .mockResolvedValueOnce(
          mockQueryResult([
            { column_ordinal: 1, name: 'id' },
            { column_ordinal: 2, name: 'extra' }
          ])
        );
      const sql = 'SELECT * FROM safe.scratch';
      const before = await adapter.describeFirstResultSet(sql, 'db');
      const after = await adapter.describeFirstResultSet(sql, 'db');
      expect(before).toHaveLength(1);
      expect(after).toHaveLength(2);
      expect(q).toHaveBeenCalledTimes(2);
    });
  });
});
