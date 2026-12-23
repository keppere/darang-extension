import { describe, expect, it } from 'vitest';
import { createFakeAdapter, type CatalogRule } from '@host/main/testing/adapters';
import {
  buildCreateSequenceSql,
  buildOwnedBySql,
  postgresSequenceDdl,
  type SequenceDefinition
} from './postgresqlSequences';

const ref = { schema: 'sales', name: 'invoice_no_seq' };
const defaults: SequenceDefinition = {
  dataType: 'bigint',
  start: 1n,
  increment: 1n,
  minValue: 1n,
  maxValue: 2n ** 63n - 1n,
  cache: 1n,
  cycle: false
};

describe('buildCreateSequenceSql', () => {
  it('writes a default sequence as a one-liner', () => {
    expect(buildCreateSequenceSql(ref, defaults)).toBe(
      'CREATE SEQUENCE IF NOT EXISTS "sales"."invoice_no_seq" AS bigint;'
    );
  });

  it('keeps start, increment, cache and cycle', () => {
    expect(
      buildCreateSequenceSql(ref, {
        ...defaults,
        start: 5000n,
        increment: 10n,
        cache: 20n,
        cycle: true
      })
    ).toBe(
      'CREATE SEQUENCE IF NOT EXISTS "sales"."invoice_no_seq" AS bigint INCREMENT BY 10 START WITH 5000 CACHE 20 CYCLE;'
    );
  });

  it('keeps explicit limits and a descending direction', () => {
    expect(
      buildCreateSequenceSql(ref, {
        dataType: 'integer',
        start: 100n,
        increment: -5n,
        minValue: 0n,
        maxValue: 100n,
        cache: 1n,
        cycle: false
      })
    ).toBe(
      'CREATE SEQUENCE IF NOT EXISTS "sales"."invoice_no_seq" AS integer INCREMENT BY -5 MINVALUE 0 MAXVALUE 100;'
    );
  });
});

describe('buildOwnedBySql', () => {
  it('links the sequence to the table column', () => {
    expect(buildOwnedBySql(ref, 'public', 'orders', 'id')).toBe(
      'ALTER SEQUENCE "sales"."invoice_no_seq" OWNED BY "public"."orders"."id";'
    );
  });
});

describe('postgresSequenceDdl', () => {
  function adapterWith(catalog: CatalogRule[]) {
    return createFakeAdapter({ dialect: 'postgresql', database: 'shop', catalog }, []);
  }

  it('reads the options from the catalog', async () => {
    const adapter = adapterWith([
      {
        match: /pg_catalog\.pg_sequence s/,
        rows: [
          {
            data_type: 'bigint',
            start: '5000',
            increment: '10',
            min_value: '1',
            max_value: '9223372036854775807',
            cache: '1',
            cycle: false
          }
        ]
      }
    ]);
    const ddl = await postgresSequenceDdl(adapter, 'shop', { ...ref, dataType: 'bigint' });
    expect(ddl.sql).toBe(
      'CREATE SEQUENCE IF NOT EXISTS "sales"."invoice_no_seq" AS bigint INCREMENT BY 10 START WITH 5000;'
    );
  });

  it('falls back to the type-only statement when the catalog has no row', async () => {
    const ddl = await postgresSequenceDdl(adapterWith([]), 'shop', {
      ...ref,
      dataType: 'bigint'
    });
    expect(ddl.sql).toBe('CREATE SEQUENCE IF NOT EXISTS "sales"."invoice_no_seq" AS bigint;');
  });
});
