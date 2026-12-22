import { beforeEach, describe, expect, it, vi } from 'vitest';

type ReadArgTypes = (
  connectionId: string,
  database: string,
  name: string,
  schema: string | undefined
) => Promise<string | undefined>;

// A plain function, not vi.fn: a vi.fn whose promise rejects fails the test even when the code under test catches it.
const lookups: Parameters<ReadArgTypes>[] = [];
let lookup: ReadArgTypes = async () => undefined;
vi.mock('@host/renderer/schemaObjects', () => ({
  readProcedureArgTypes: (...args: Parameters<ReadArgTypes>) => {
    lookups.push(args);
    return lookup(...args);
  }
}));

const { mssqlUi } = await import('./ui');

const context = {
  connectionId: 'c1',
  database: 'shop',
  schema: 'dbo',
  name: 'p',
  argTypes: undefined
};

describe('SQL Server "Exec…" routine call', () => {
  beforeEach(() => {
    lookups.length = 0;
  });

  it('reads a missing signature from the catalog and names every parameter', async () => {
    lookup = async () => '@in_val int, @out_val float OUTPUT';
    const sql = await mssqlUi.routineCall.sql(context, '[dbo].[p]');
    expect(lookups).toEqual([['c1', 'shop', 'p', 'dbo']]);
    expect(sql).toBe(
      'DECLARE @out_val float;\nEXEC [dbo].[p] @in_val = NULL, @out_val = @out_val OUTPUT;\nSELECT @out_val AS [out_val];'
    );
  });

  it('falls back to a bare EXEC when the catalog cannot be read', async () => {
    lookup = async () => {
      throw new Error('no connection');
    };
    expect(await mssqlUi.routineCall.sql(context, '[dbo].[p]')).toBe('EXEC [dbo].[p];');
  });

  it('uses the signature the tree row carries without asking the catalog', async () => {
    const sql = await mssqlUi.routineCall.sql({ ...context, argTypes: '@a int' }, '[dbo].[p]');
    expect(lookups).toEqual([]);
    expect(sql).toBe('EXEC [dbo].[p] @a = NULL;');
  });
});
