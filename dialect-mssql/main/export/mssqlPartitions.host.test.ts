import { describe, expect, it } from 'vitest';
import type { DatabaseAdapter } from '@host/main/dialects';
import { mssqlTablePartitioning } from './mssqlPartitions';

const row = {
  scheme: 'years',
  partition_function: "by_year's",
  column_name: 'yr',
  parameter_type: 'decimal',
  max_length: 5,
  precision: 6,
  scale: 0,
  is_right: false
};

const sourceOf = (table: object[]) =>
  ({
    query: async (sql: string) => {
      if (sql.includes('partition_range_values')) {
        return { rows: [{ boundary: '2025' }, { boundary: '2026' }] };
      }
      return { rows: sql.includes('partition_parameters') ? table : [{ name: 'alone' }] };
    }
  }) as unknown as DatabaseAdapter;

describe('mssqlTablePartitioning', () => {
  it('is nothing for a table that is not divided', async () => {
    expect(await mssqlTablePartitioning(sourceOf([]), 'db', 'dbo', 't')).toBeUndefined();
  });

  it('makes the function and the scheme where they are missing', async () => {
    const found = await mssqlTablePartitioning(sourceOf([row]), 'db', 'dbo', 't');
    expect(found?.storedOn).toBe('[years]([yr])');
    expect(found?.undividedIndexes).toEqual(new Set(['alone']));
    expect(found?.setup).toContain("WHERE name = N'by_year''s'");
    expect(found?.setup).toContain(
      "CREATE PARTITION FUNCTION [by_year's] (decimal(6, 0)) AS RANGE LEFT FOR VALUES (2025, 2026);"
    );
    expect(found?.setup).toContain(
      "CREATE PARTITION SCHEME [years] AS PARTITION [by_year's] ALL TO ([PRIMARY]);"
    );
  });
});
