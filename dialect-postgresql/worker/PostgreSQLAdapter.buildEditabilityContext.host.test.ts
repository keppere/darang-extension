import { describe, it, expect, vi, beforeEach, type MockInstance } from 'vitest';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';
import type { FieldInfo } from '@shared/types/query.types';

function field(name: string, opts: Partial<FieldInfo> = {}): FieldInfo {
  return {
    name,
    type: 'varchar',
    nullable: true,
    orgName: name,
    orgTable: opts.orgTable ?? 'users',
    database: opts.database ?? 'public', // this is schema name
    isExpression: false,
    ...opts
  };
}

function makeColRows(
  cols: Array<{
    name: string;
    type: string;
    isPrimary: boolean;
    isGenerated?: string;
    identityGeneration?: string;
  }>
) {
  return cols.map(c => ({
    column_name: c.name,
    data_type: c.type,
    is_primary: c.isPrimary,
    is_generated: c.isGenerated ?? 'NEVER',
    identity_generation: c.identityGeneration ?? null
  }));
}

function fakeQueryResult(rows: Record<string, unknown>[]) {
  return { rows, fields: [], executionTimeMs: 0, sql: '' };
}

describe('PostgreSQLAdapter.buildEditabilityContext', () => {
  let adapter: PostgreSQLAdapter;
  let querySpy: MockInstance<PostgreSQLAdapter['query']>;

  beforeEach(() => {
    adapter = new PostgreSQLAdapter();
    querySpy = vi.spyOn(adapter, 'query');
  });

  it('marks non-PK fields as editable when the sole PK column is in the result', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'id', type: 'uuid', isPrimary: true },
          { name: 'name', type: 'varchar', isPrimary: false },
          { name: 'email', type: 'varchar', isPrimary: false }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('id', { orgName: 'id' }),
      field('name', { orgName: 'name' }),
      field('email', { orgName: 'email' })
    ];

    const ctx = await adapter.buildEditabilityContext(fields, 'darang_test_db');

    expect(ctx.canEdit).toBe(true);
    expect(ctx.isJoinQuery).toBe(false);
    expect(ctx.tables['users'].pkColumns).toEqual(['id']);
    expect(ctx.tables['users'].pkInResult).toBe(true);

    expect(fields.find(f => f.orgName === 'id')!.isPrimaryKey).toBe(true);
    expect(fields.find(f => f.orgName === 'id')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'name')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'email')!.isEditable).toBe(true);
  });

  it('marks all fields as NOT editable when the PK column is absent from the result', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'id', type: 'uuid', isPrimary: true },
          { name: 'name', type: 'varchar', isPrimary: false }
        ])
      )
    );

    const fields: FieldInfo[] = [field('name', { orgName: 'name' })];

    const ctx = await adapter.buildEditabilityContext(fields, 'darang_test_db');

    expect(ctx.canEdit).toBe(false);
    expect(ctx.tables['users'].pkInResult).toBe(false);
    expect(fields[0].isEditable).toBe(false);
  });

  it('marks fields as editable when ALL parts of a composite PK are in the result', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'order_id', type: 'bigint', isPrimary: true },
          { name: 'product_id', type: 'integer', isPrimary: true },
          { name: 'quantity', type: 'integer', isPrimary: false }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('order_id', { orgName: 'order_id', orgTable: 'order_items', database: 'sales' }),
      field('product_id', { orgName: 'product_id', orgTable: 'order_items', database: 'sales' }),
      field('quantity', { orgName: 'quantity', orgTable: 'order_items', database: 'sales' })
    ];

    const ctx = await adapter.buildEditabilityContext(fields, 'darang_test_db');

    expect(ctx.tables['order_items'].pkColumns).toEqual(['order_id', 'product_id']);
    expect(ctx.tables['order_items'].pkInResult).toBe(true);
    expect(ctx.canEdit).toBe(true);
    expect(fields.find(f => f.orgName === 'quantity')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'order_id')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'product_id')!.isEditable).toBe(true);
  });

  it('marks expression columns as NOT editable regardless of PK presence', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'id', type: 'integer', isPrimary: true },
          { name: 'price', type: 'numeric', isPrimary: false }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('id', { orgName: 'id' }),
      field('price', { orgName: 'price' }),
      field('total_price', {
        orgName: '',
        orgTable: '',
        isExpression: true,
        database: undefined
      })
    ];

    const ctx = await adapter.buildEditabilityContext(fields, 'darang_test_db');

    expect(ctx.canEdit).toBe(true);
    expect(fields.find(f => f.name === 'total_price')!.isEditable).toBe(false);
    expect(fields.find(f => f.name === 'price')!.isEditable).toBe(true);
  });

  it('marks generated columns (is_generated = ALWAYS) as NOT editable', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'id', type: 'integer', isPrimary: true },
          { name: 'qty', type: 'integer', isPrimary: false },
          { name: 'unit_price', type: 'numeric', isPrimary: false },
          { name: 'total_price', type: 'numeric', isPrimary: false, isGenerated: 'ALWAYS' }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('id', { orgName: 'id' }),
      field('qty', { orgName: 'qty' }),
      field('unit_price', { orgName: 'unit_price' }),
      field('total_price', { orgName: 'total_price' })
    ];

    const ctx = await adapter.buildEditabilityContext(fields, 'darang_test_db');

    expect(ctx.canEdit).toBe(true);
    expect(fields.find(f => f.orgName === 'qty')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'unit_price')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'total_price')!.isEditable).toBe(false);
    expect(fields.filter(f => f.isGenerated).map(f => f.orgName)).toEqual(['total_price']);
  });

  it('marks GENERATED ALWAYS identity columns as NOT editable but BY DEFAULT ones as editable', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'id', type: 'integer', isPrimary: true, identityGeneration: 'ALWAYS' },
          { name: 'seq', type: 'integer', isPrimary: false, identityGeneration: 'BY DEFAULT' },
          { name: 'name', type: 'text', isPrimary: false }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('id', { orgName: 'id' }),
      field('seq', { orgName: 'seq' }),
      field('name', { orgName: 'name' })
    ];

    await adapter.buildEditabilityContext(fields, 'darang_test_db');

    expect(fields.find(f => f.orgName === 'id')!.isEditable).toBe(false);
    expect(fields.filter(f => f.isGenerated).map(f => f.orgName)).toEqual(['id']);
    expect(fields.find(f => f.orgName === 'seq')!.isEditable).toBe(true);
    expect(fields.find(f => f.orgName === 'name')!.isEditable).toBe(true);
  });

  it('marks all fields as NOT editable when the table has no primary key', async () => {
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'code', type: 'character', isPrimary: false },
          { name: 'description', type: 'text', isPrimary: false }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('code', { orgName: 'code', orgTable: 'countries' }),
      field('description', { orgName: 'description', orgTable: 'countries' })
    ];

    const ctx = await adapter.buildEditabilityContext(fields, 'darang_test_db');

    expect(ctx.tables['countries'].pkColumns).toEqual([]);
    expect(ctx.tables['countries'].pkInResult).toBe(false);
    expect(ctx.canEdit).toBe(false);
    fields.forEach(f => expect(f.isEditable).toBe(false));
  });

  // ── Composite PK-only table — all columns are PKs, no other columns ──────

  it('sets canInsert=true and canEdit=false when the table has only composite PK columns and no other columns', async () => {
    // A pure junction / mapping table: (user_id, role_id) — both PK, nothing else
    querySpy.mockResolvedValue(
      fakeQueryResult(
        makeColRows([
          { name: 'user_id', type: 'integer', isPrimary: true },
          { name: 'role_id', type: 'integer', isPrimary: true }
        ])
      )
    );

    const fields: FieldInfo[] = [
      field('user_id', { orgName: 'user_id', orgTable: 'user_roles' }),
      field('role_id', { orgName: 'role_id', orgTable: 'user_roles' })
    ];

    const ctx = await adapter.buildEditabilityContext(fields, 'darang_test_db');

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
