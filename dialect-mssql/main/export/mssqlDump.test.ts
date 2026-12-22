import { describe, it, expect } from 'vitest';
import { dropForeignKeyIfExists } from './mssqlDump';

describe('dropForeignKeyIfExists', () => {
  it('guards the ALTER with the table existing, so restoring into an empty database works', () => {
    expect(dropForeignKeyIfExists('[app].[invoice]', '[FK_invoice_dept]')).toBe(
      "IF OBJECT_ID(N'[app].[invoice]', N'U') IS NOT NULL ALTER TABLE [app].[invoice] DROP CONSTRAINT IF EXISTS [FK_invoice_dept];"
    );
  });

  it('doubles a quote in the table name inside the OBJECT_ID literal', () => {
    expect(dropForeignKeyIfExists("[s].[it's]", '[fk]')).toContain("N'[s].[it''s]'");
  });
});
