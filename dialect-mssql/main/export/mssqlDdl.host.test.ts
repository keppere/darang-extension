import { describe, expect, it } from 'vitest';
import type { DatabaseAdapter } from '@host/main/dialects';
import type { ColumnInfo } from '@shared/types/query.types';
import { buildMssqlTableDdl, buildUntrustedChecksSql } from './mssqlDdl';

const column = (name: string, type: string, more: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name,
  type,
  nullable: true,
  isPrimaryKey: false,
  isAutoIncrement: false,
  ...more
});

describe('buildMssqlTableDdl', () => {
  it('keeps what a column cannot be loaded without: collation, seed and step, the name of its default', async () => {
    const source = {
      getColumns: async () => [
        column('id', 'BIGINT', {
          isAutoIncrement: true,
          identitySeed: '-5',
          identityIncrement: '-10'
        }),
        column('note', 'VARCHAR(100)', { collation: 'Cyrillic_General_CI_AS' }),
        column('state', 'INT', { defaultValue: '((1))', defaultConstraintName: 'state_is_new' })
      ],
      getIndexes: async () => [],
      query: async (sql: string) => ({
        rows: sql.includes('extended_properties') ? [{ comment: "What's new" }] : []
      })
    } as unknown as DatabaseAdapter;
    const ddl = await buildMssqlTableDdl(source, 'db', 't', 'dbo');
    expect(ddl).toContain('[id] BIGINT IDENTITY(-5,-10) NOT NULL');
    expect(ddl).toContain("@value=N'What''s new'");
    expect(ddl).toContain('[note] VARCHAR(100) COLLATE Cyrillic_General_CI_AS NULL');
    expect(ddl).toContain('CONSTRAINT [state_is_new] DEFAULT ((1))');
  });
});

describe('constraints that the rows of a table may break', () => {
  const source = {
    getColumns: async () => [column('n', 'INT')],
    getIndexes: async () => [],
    getCheckConstraints: async () => [
      { name: 'positive', expression: '([n]>(0))', enforced: true },
      { name: 'small', expression: '([n]<(9))', enforced: true }
    ],
    query: async (sql: string) => ({
      rows: sql.includes('sys.check_constraints')
        ? [{ name: 'positive', definition: '([n]>(0))', is_disabled: true }]
        : []
    })
  } as unknown as DatabaseAdapter;

  it('are not in CREATE TABLE', async () => {
    const ddl = await buildMssqlTableDdl(source, 'db', 't', 'dbo');
    expect(ddl).toContain('CONSTRAINT [small] CHECK');
    expect(ddl).not.toContain('positive');
  });

  it('are added without a look at the rows, and stay disabled', async () => {
    expect(await buildUntrustedChecksSql(source, 'db', 'dbo', 't')).toEqual([
      'ALTER TABLE [dbo].[t] WITH NOCHECK ADD CONSTRAINT [positive] CHECK (([n]>(0)));',
      'ALTER TABLE [dbo].[t] NOCHECK CONSTRAINT [positive];'
    ]);
  });
});
