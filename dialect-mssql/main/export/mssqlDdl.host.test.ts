import { describe, expect, it } from 'vitest';
import type { DatabaseAdapter } from '@host/main/dialects';
import type { ColumnInfo } from '@shared/types/query.types';
import { buildMssqlTableDdl } from './mssqlDdl';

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
      query: async () => ({ rows: [{ comment: "What's new" }] })
    } as unknown as DatabaseAdapter;
    const ddl = await buildMssqlTableDdl(source, 'db', 't', 'dbo');
    expect(ddl).toContain('[id] BIGINT IDENTITY(-5,-10) NOT NULL');
    expect(ddl).toContain("@value=N'What''s new'");
    expect(ddl).toContain('[note] VARCHAR(100) COLLATE Cyrillic_General_CI_AS NULL');
    expect(ddl).toContain('CONSTRAINT [state_is_new] DEFAULT ((1))');
  });
});
