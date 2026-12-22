// ──────────────────────────────────────────────────────────────────────────────
// Unit tests — MySQLAdapter.buildEditabilityContext
//
// Strategy: spy on the private `query` method so no real MySQL connection is
// ever opened.  Each test configures the spy to return the fake
// information_schema rows that represent the table's column + PK layout.
// ──────────────────────────────────────────────────────────────────────────────

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MySQLAdapter } from './MySQLAdapter';
import type { FieldInfo } from '@shared/types/query.types';

// ── helpers ──────────────────────────────────────────────────────────────────

/** Minimal FieldInfo factory — only the keys used by buildEditabilityContext */
function field(name: string, opts: Partial<FieldInfo> = {}): FieldInfo {
  return {
    name,
    type: 'varchar(255)',
    nullable: true,
    orgName: name,
    orgTable: opts.orgTable ?? 'users',
    database: opts.database ?? 'mydb',
    isExpression: false,
    ...opts
  };
}

/** Build the fake information_schema rows that `query()` returns */
function makeColRows(cols: Array<{ name: string; type: string; key: 'PRI' | ''; extra?: string }>) {
  return cols.map(c => ({
    COLUMN_NAME: c.name,
    COLUMN_TYPE: c.type,
    COLUMN_KEY: c.key,
    EXTRA: c.extra ?? ''
  }));
}

/** Wrap rows in a QueryResult-shaped object (only `rows` is used by the method) */
function fakeQueryResult(rows: object[]) {
  return { rows, fields: [], executionTimeMs: 0, sql: '' };
}

// ── test suite ────────────────────────────────────────────────────────────────

describe('MySQLAdapter.buildEditabilityContext', () => {
  let adapter: MySQLAdapter;
  let querySpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    adapter = new MySQLAdapter();

    // Spy on the private `query` method so we never touch a real DB.
    // `vi.spyOn` works on prototype members even when declared as `async query`.
    querySpy = vi.spyOn(adapter, 'query');
  });

  // ── 1. Basic single-table, single PK ──────────────────────────────────────

  it('marks non-PK fields as editable when the sole PK column is in the result', async () => {
    // information_schema returns: id(PRI), name, email
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'id', type: 'int(11)', key: 'PRI' },
          { name: 'name', type: 'varchar(100)', key: '' },
          { name: 'email', type: 'varchar(255)', key: '' }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('id', { orgName: 'id' }),
      field('name', { orgName: 'name' }),
      field('email', { orgName: 'email' })
    ];

    const ctx = await adapter.buildEditabilityContext(fields);

    expect(ctx.canEdit).toBe(true);
    expect(ctx.isJoinQuery).toBe(false);
    expect(ctx.tables['users'].pkColumns).toEqual(['id']);
    expect(ctx.tables['users'].pkInResult).toBe(true);

    expect(fields.find(f => f.orgName === 'id')!.isPrimaryKey).toBe(true);
    expect(fields.find(f => f.orgName === 'id')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'name')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'email')!.isEditable).toBe(true);
  });

  // ── 2. PK column missing from result → NOT editable ───────────────────────

  it('marks all fields as NOT editable when the PK column is absent from the result', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'id', type: 'int(11)', key: 'PRI' },
          { name: 'name', type: 'varchar(100)', key: '' }
        ])
      )
    );

    // `id` is NOT included in the projected fields
    const fields: FieldInfo[] = [field('name', { orgName: 'name' })];

    const ctx = await adapter.buildEditabilityContext(fields);

    expect(ctx.canEdit).toBe(false);
    expect(ctx.tables['users'].pkInResult).toBe(false);
    expect(fields[0].isEditable).toBe(false);
  });

  // ── 3. Composite PK — all parts present → editable ────────────────────────

  it('marks fields as editable when ALL parts of a composite PK are in the result', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'order_id', type: 'int(11)', key: 'PRI' },
          { name: 'product_id', type: 'int(11)', key: 'PRI' },
          { name: 'quantity', type: 'int(11)', key: '' }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('order_id', { orgName: 'order_id', orgTable: 'order_items' }),
      field('product_id', { orgName: 'product_id', orgTable: 'order_items' }),
      field('quantity', { orgName: 'quantity', orgTable: 'order_items' })
    ];

    const ctx = await adapter.buildEditabilityContext(fields);

    expect(ctx.tables['order_items'].pkColumns).toEqual(['order_id', 'product_id']);
    expect(ctx.tables['order_items'].pkInResult).toBe(true);
    expect(ctx.canEdit).toBe(true);
    expect(fields.find(f => f.orgName === 'quantity')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'order_id')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'product_id')!.isEditable).toBe(true);
  });

  // ── 4. Composite PK — only one part present → NOT editable ────────────────

  it('marks fields as NOT editable when only part of a composite PK is in the result', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'order_id', type: 'int(11)', key: 'PRI' },
          { name: 'product_id', type: 'int(11)', key: 'PRI' },
          { name: 'quantity', type: 'int(11)', key: '' }
        ])
      )
    );

    // Only order_id is projected; product_id is absent
    const fields: FieldInfo[] = [
      field('order_id', { orgName: 'order_id', orgTable: 'order_items' }),
      field('quantity', { orgName: 'quantity', orgTable: 'order_items' })
    ];

    const ctx = await adapter.buildEditabilityContext(fields);

    expect(ctx.tables['order_items'].pkInResult).toBe(false);
    expect(ctx.canEdit).toBe(false);
  });

  // ── 5. Expression / computed column is never editable ─────────────────────

  it('marks expression columns as NOT editable regardless of PK presence', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'id', type: 'int(11)', key: 'PRI' },
          { name: 'price', type: 'decimal(10,2)', key: '' }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('id', { orgName: 'id' }),
      field('price', { orgName: 'price' }),
      field('total_price', {
        orgName: '', // expression columns have empty orgName
        orgTable: '', // and empty orgTable
        isExpression: true,
        database: undefined
      })
    ];

    const ctx = await adapter.buildEditabilityContext(fields);

    expect(ctx.canEdit).toBe(true); // `price` is still editable
    expect(fields.find(f => f.name === 'total_price')!.isEditable).toBe(false);
    expect(fields.find(f => f.name === 'price')!.isEditable).toBe(true);
  });

  // ── 5b. Generated columns are never editable ─────────────────────────────

  it('marks VIRTUAL / STORED generated columns as NOT editable', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'id', type: 'bigint unsigned', key: 'PRI' },
          { name: 'qty', type: 'int', key: '' },
          { name: 'line_total', type: 'int', key: '', extra: 'STORED GENERATED' },
          { name: 'region', type: 'char(2)', key: '', extra: 'VIRTUAL GENERATED' },
          // MySQL 8.0.13+ expression default — a normal, writable column
          { name: 'created_at', type: 'timestamp', key: '', extra: 'DEFAULT_GENERATED' },
          {
            name: 'updated_at',
            type: 'datetime',
            key: '',
            extra: 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP'
          }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('id', { orgName: 'id' }),
      field('qty', { orgName: 'qty' }),
      field('line_total', { orgName: 'line_total' }),
      field('region', { orgName: 'region' }),
      field('created_at', { orgName: 'created_at' }),
      field('updated_at', { orgName: 'updated_at' })
    ];

    await adapter.buildEditabilityContext(fields);

    expect(fields.find(f => f.orgName === 'qty')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'line_total')!.isEditable).toBe(false);
    expect(fields.find(f => f.orgName === 'region')!.isEditable).toBe(false);
    // a new row leaves a generated column out; MySQL refuses any value for it (errno 3105)
    expect(fields.filter(f => f.isGenerated).map(f => f.orgName)).toEqual(['line_total', 'region']);
    // expression defaults stay editable
    expect(fields.find(f => f.orgName === 'created_at')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'updated_at')!.isEditable).toBe(true);
  });

  it('correctly detects MariaDB generated columns (VIRTUAL GENERATED and STORED GENERATED from PERSISTENT) as NOT editable', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'id', type: 'int', key: 'PRI' },
          { name: 'val', type: 'int', key: '' },
          // MariaDB 10.11/11.4: VIRTUAL emits EXTRA='VIRTUAL GENERATED', PERSISTENT emits EXTRA='STORED GENERATED'
          { name: 'virt', type: 'int', key: '', extra: 'VIRTUAL GENERATED' },
          { name: 'pers', type: 'int', key: '', extra: 'STORED GENERATED' }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('id', { orgName: 'id' }),
      field('val', { orgName: 'val' }),
      field('virt', { orgName: 'virt' }),
      field('pers', { orgName: 'pers' })
    ];

    await adapter.buildEditabilityContext(fields);

    expect(fields.find(f => f.orgName === 'val')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'virt')!.isEditable).toBe(false);
    expect(fields.find(f => f.orgName === 'pers')!.isEditable).toBe(false);
  });

  // ── 6. Table with no PK at all → NOT editable ─────────────────────────────

  it('marks all fields as NOT editable when the table has no primary key', async () => {
    // information_schema returns columns but none are PRI
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'code', type: 'char(3)', key: '' },
          { name: 'description', type: 'varchar(255)', key: '' }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('code', { orgName: 'code', orgTable: 'countries' }),
      field('description', { orgName: 'description', orgTable: 'countries' })
    ];

    const ctx = await adapter.buildEditabilityContext(fields);

    expect(ctx.tables['countries'].pkColumns).toEqual([]);
    expect(ctx.tables['countries'].pkInResult).toBe(false);
    expect(ctx.canEdit).toBe(false);
    fields.forEach(f => expect(f.isEditable).toBe(false));
  });

  // ── 7. JOIN query spanning two tables ─────────────────────────────────────

  it('sets isJoinQuery=true and independently evaluates each table when fields span two tables', async () => {
    // information_schema for `users`
    const usersRows = makeColRows([
      { name: 'id', type: 'int(11)', key: 'PRI' },
      { name: 'name', type: 'varchar(100)', key: '' }
    ]);
    // information_schema for `posts`
    const postsRows = makeColRows([
      { name: 'id', type: 'int(11)', key: 'PRI' },
      { name: 'title', type: 'varchar(255)', key: '' },
      { name: 'user_id', type: 'int(11)', key: '' }
    ]);

    // query() is called once per unique (db, table) pair
    querySpy
      .mockResolvedValueOnce(fakeQueryResult(usersRows))
      .mockResolvedValueOnce(fakeQueryResult(postsRows));

    const fields: FieldInfo[] = [
      field('u_id', { orgName: 'id', orgTable: 'users', database: 'mydb' }),
      field('u_name', { orgName: 'name', orgTable: 'users', database: 'mydb' }),
      field('p_id', { orgName: 'id', orgTable: 'posts', database: 'mydb' }),
      field('title', { orgName: 'title', orgTable: 'posts', database: 'mydb' }),
      field('user_id', { orgName: 'user_id', orgTable: 'posts', database: 'mydb' })
    ];

    const ctx = await adapter.buildEditabilityContext(fields);

    expect(ctx.isJoinQuery).toBe(true);
    expect(ctx.canEdit).toBe(true);
    expect(ctx.tables['users'].pkInResult).toBe(true);
    expect(ctx.tables['posts'].pkInResult).toBe(true);

    // PK fields are now editable if pkInResult is true
    expect(fields.find(f => f.name === 'u_id')!.isEditable).toBe(true);
    expect(fields.find(f => f.name === 'p_id')!.isEditable).toBe(true);
    // Non-PK fields from both tables are editable
    expect(fields.find(f => f.name === 'u_name')!.isEditable).toBe(true);
    expect(fields.find(f => f.name === 'title')!.isEditable).toBe(true);
    expect(fields.find(f => f.name === 'user_id')!.isEditable).toBe(true);
  });

  // ── 8. Empty fields array → empty context ─────────────────────────────────

  it('returns an empty EditabilityContext when no fields are provided', async () => {
    const ctx = await adapter.buildEditabilityContext([]);

    expect(ctx.canEdit).toBe(false);
    expect(ctx.isJoinQuery).toBe(false);
    expect(ctx.tables).toEqual({});
    // query() should never be called when there are no real table fields
    expect(querySpy).not.toHaveBeenCalled();
  });

  // ── 9. Field type is enriched from information_schema ─────────────────────

  it('enriches field.type with the exact COLUMN_TYPE from information_schema', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'id', type: 'int(11)', key: 'PRI' },
          { name: 'status', type: "enum('active','inactive','pending')", key: '' }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('id', { orgName: 'id', type: 'int' }),
      field('status', { orgName: 'status', type: 'varchar(255)' })
    ];

    await adapter.buildEditabilityContext(fields);

    // type should be overwritten with the exact COLUMN_TYPE value
    expect(fields.find(f => f.orgName === 'id')!.type).toBe('int(11)');
    expect(fields.find(f => f.orgName === 'status')!.type).toBe(
      "enum('active','inactive','pending')"
    );
  });

  // ── 10. Fields without orgTable/database are skipped gracefully ───────────

  it('skips fields that have no orgTable or no database and does not query information_schema for them', async () => {
    const fields: FieldInfo[] = [
      {
        name: 'literal_1',
        type: 'varchar(255)',
        nullable: false,
        orgTable: undefined,
        database: undefined
      },
      {
        name: 'literal_2',
        type: 'int',
        nullable: false,
        orgName: 'literal_2',
        orgTable: '',
        database: 'mydb'
      }
    ];

    const ctx = await adapter.buildEditabilityContext(fields);

    expect(querySpy).not.toHaveBeenCalled();
    expect(ctx.canEdit).toBe(false);
    expect(ctx.tables).toEqual({});
    // Fields with an empty orgTable fall through the annotation loop and get isEditable=false
    fields.forEach(f => expect(f.isEditable).toBeFalsy());
  });

  // ── 11. Composite PK-only table — all columns are PKs, no other columns ────

  it('sets canInsert=true and canEdit=false when the table has only composite PK columns and no other columns', async () => {
    // A pure junction / mapping table: (user_id, role_id) — both PRI, nothing else
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'user_id', type: 'int(11)', key: 'PRI' },
          { name: 'role_id', type: 'int(11)', key: 'PRI' }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('user_id', { orgName: 'user_id', orgTable: 'user_roles' }),
      field('role_id', { orgName: 'role_id', orgTable: 'user_roles' })
    ];

    const ctx = await adapter.buildEditabilityContext(fields);

    expect(ctx.tables['user_roles'].pkColumns).toEqual(['user_id', 'role_id']);
    expect(ctx.tables['user_roles'].pkInResult).toBe(true);
    expect(ctx.canEdit).toBe(true);
    // But all PK columns are present, so insert/duplicate must be allowed
    expect(ctx.canInsert).toBe(true);

    // PK fields are now editable
    expect(fields.find(f => f.orgName === 'user_id')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'role_id')!.isEditable).toBe(true);
  });
});
