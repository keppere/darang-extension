import { describe, expect, it } from 'vitest';
import { col, createFakeAdapter, pk, type CatalogRule } from '@host/main/testing/adapters';
import {
  buildIdentityResetSQL,
  buildPostgresTableDdl,
  getPgIdentityColumns
} from './postgresqlDdl';

interface IndexRow {
  index_name: string;
  indexdef: string;
}

function indexCatalog(rows: IndexRow[]): CatalogRule {
  return { match: /pg_get_indexdef/, rows: rows.map(r => ({ ...r })) };
}

async function exportIndexes(
  indexes: { name: string; columns: string[]; unique: boolean; type: string }[],
  rows: IndexRow[]
): Promise<string[]> {
  const adapter = createFakeAdapter(
    {
      dialect: 'postgresql',
      database: 'shop',
      schemas: ['public'],
      tables: [
        {
          schema: 'public',
          name: 'customers',
          columns: [pk('id', 'integer'), col('email', 'text'), col('tags', 'jsonb')],
          indexes
        }
      ],
      catalog: [indexCatalog(rows)]
    },
    []
  );
  const ddl = await buildPostgresTableDdl(adapter, 'shop', 'customers', 'public');
  return ddl.split('\n').filter(line => /^CREATE (UNIQUE )?INDEX/.test(line));
}

describe('buildPostgresTableDdl indexes', () => {
  it('keeps an expression index as an expression, not a quoted column', async () => {
    const lines = await exportIndexes(
      [
        {
          name: 'customers_email_lower',
          columns: ['lower(email::text)'],
          unique: true,
          type: 'btree'
        }
      ],
      [
        {
          index_name: 'customers_email_lower',
          indexdef:
            'CREATE UNIQUE INDEX customers_email_lower ON public.customers USING btree (lower(email))'
        }
      ]
    );
    expect(lines).toEqual([
      'CREATE UNIQUE INDEX "customers_email_lower" ON "public"."customers" USING btree (lower(email));'
    ]);
  });

  it('keeps the WHERE clause of a partial index', async () => {
    const lines = await exportIndexes(
      [{ name: 'customers_active_idx', columns: ['email'], unique: false, type: 'btree' }],
      [
        {
          index_name: 'customers_active_idx',
          indexdef:
            "CREATE INDEX customers_active_idx ON public.customers USING btree (email) WHERE (email <> ''::text)"
        }
      ]
    );
    expect(lines).toEqual([
      `CREATE INDEX "customers_active_idx" ON "public"."customers" USING btree (email) WHERE (email <> ''::text);`
    ]);
  });

  it('keeps INCLUDE columns, DESC and NULLS FIRST', async () => {
    const lines = await exportIndexes(
      [
        { name: 'customers_cover', columns: ['email', 'id'], unique: false, type: 'btree' },
        { name: 'customers_tags', columns: ['tags'], unique: false, type: 'gin' }
      ],
      [
        {
          index_name: 'customers_cover',
          indexdef:
            'CREATE INDEX customers_cover ON public.customers USING btree (email DESC NULLS FIRST) INCLUDE (id)'
        },
        {
          index_name: 'customers_tags',
          indexdef:
            'CREATE INDEX customers_tags ON public.customers USING gin (tags jsonb_path_ops) WITH (fastupdate=off)'
        }
      ]
    );
    expect(lines).toEqual([
      'CREATE INDEX "customers_cover" ON "public"."customers" USING btree (email DESC NULLS FIRST) INCLUDE (id);',
      'CREATE INDEX "customers_tags" ON "public"."customers" USING gin (tags jsonb_path_ops) WITH (fastupdate=off);'
    ]);
  });

  it('writes the target schema, not the source one, and drops ONLY from a partitioned parent', async () => {
    const lines = await exportIndexes(
      [
        {
          name: 'customers_email_lower',
          columns: ['lower(email::text)'],
          unique: false,
          type: 'btree'
        }
      ],
      [
        {
          index_name: 'customers_email_lower',
          indexdef:
            'CREATE INDEX customers_email_lower ON ONLY other."Customers" USING btree (lower(email))'
        }
      ]
    );
    expect(lines).toEqual([
      'CREATE INDEX "customers_email_lower" ON "public"."customers" USING btree (lower(email));'
    ]);
  });

  it('leaves plain btree and hash indexes in the form they always had', async () => {
    const lines = await exportIndexes(
      [
        { name: 'customers_email_idx', columns: ['email'], unique: true, type: 'btree' },
        { name: 'customers_pair_idx', columns: ['email', 'id'], unique: false, type: 'btree' },
        { name: 'customers_hash_idx', columns: ['email'], unique: false, type: 'hash' }
      ],
      [
        {
          index_name: 'customers_email_idx',
          indexdef:
            'CREATE UNIQUE INDEX customers_email_idx ON public.customers USING btree (email)'
        },
        {
          index_name: 'customers_pair_idx',
          indexdef: 'CREATE INDEX customers_pair_idx ON public.customers USING btree (email, id)'
        },
        {
          index_name: 'customers_hash_idx',
          indexdef: 'CREATE INDEX customers_hash_idx ON public.customers USING hash (email)'
        }
      ]
    );
    expect(lines).toEqual([
      'CREATE UNIQUE INDEX "customers_email_idx" ON "public"."customers" ("email");',
      'CREATE INDEX "customers_pair_idx" ON "public"."customers" ("email", "id");',
      'CREATE INDEX "customers_hash_idx" ON "public"."customers" USING HASH ("email");'
    ]);
  });

  it('falls back to the column list when the catalog cannot be read', async () => {
    const lines = await exportIndexes(
      [{ name: 'customers_email_idx', columns: ['email'], unique: true, type: 'btree' }],
      []
    );
    expect(lines).toEqual([
      'CREATE UNIQUE INDEX "customers_email_idx" ON "public"."customers" ("email");'
    ]);
  });
});

function tableDdlAdapter(columns: ReturnType<typeof col>[], catalog: CatalogRule[]) {
  return createFakeAdapter(
    {
      dialect: 'postgresql',
      database: 'shop',
      schemas: ['public'],
      tables: [{ schema: 'public', name: 'orders', columns }],
      catalog
    },
    []
  );
}

describe('buildPostgresTableDdl generated columns', () => {
  const generatedColumns = [
    pk('id', 'integer'),
    col('qty', 'integer'),
    col('total', 'integer', {
      isGenerated: true,
      generationExpression: '(qty * 2)',
      generationType: 'STORED'
    }),
    col('label', 'text', {
      nullable: false,
      isGenerated: true,
      generationExpression: 'upper((name)::text)',
      generationType: 'VIRTUAL'
    })
  ];

  it('writes a stored generated column with its expression', async () => {
    const ddl = await buildPostgresTableDdl(
      tableDdlAdapter(generatedColumns, []),
      'shop',
      'orders',
      'public'
    );
    expect(ddl).toContain('"total" integer GENERATED ALWAYS AS ((qty * 2)) STORED');
  });

  it('writes a virtual generated column as STORED so the dump loads before PostgreSQL 18', async () => {
    const ddl = await buildPostgresTableDdl(
      tableDdlAdapter(generatedColumns, []),
      'shop',
      'orders',
      'public'
    );
    expect(ddl).toContain('"label" text NOT NULL GENERATED ALWAYS AS (upper((name)::text)) STORED');
    expect(ddl).not.toContain('VIRTUAL');
  });
});

describe('buildPostgresTableDdl owned sequences', () => {
  const ownedCatalog: CatalogRule = {
    match: /d\.deptype = 'a'/,
    rows: [{ column_name: 'id', sequence_schema: 'public', sequence_name: 'orders_id_seq' }]
  };
  const columns = [pk('id', 'integer', { isAutoIncrement: true }), col('note', 'text')];

  it('points the column at the exported sequence and makes the column its owner', async () => {
    const ddl = await buildPostgresTableDdl(
      tableDdlAdapter(columns, [ownedCatalog]),
      'shop',
      'orders',
      'public',
      new Set(['public.orders_id_seq'])
    );
    expect(ddl).toContain(
      `"id" integer NOT NULL DEFAULT nextval('"public"."orders_id_seq"'::regclass)`
    );
    expect(ddl).not.toContain('SERIAL');
    expect(ddl).toContain(
      'ALTER SEQUENCE "public"."orders_id_seq" OWNED BY "public"."orders"."id";'
    );
  });

  it('keeps SERIAL when the sequence is not part of the export', async () => {
    const ddl = await buildPostgresTableDdl(
      tableDdlAdapter(columns, [ownedCatalog]),
      'shop',
      'orders',
      'public',
      new Set()
    );
    expect(ddl).toContain('"id" SERIAL NOT NULL');
    expect(ddl).not.toContain('OWNED BY');
  });
});

describe('buildIdentityResetSQL', () => {
  const identityCatalog: CatalogRule = {
    match: /attidentity/,
    rows: [{ attname: 'id', attidentity: 'd', seqstart: null }]
  };

  it('moves an identity sequence to its source position, not just past the rows', async () => {
    const adapter = tableDdlAdapter(
      [pk('id', 'integer')],
      [identityCatalog, { match: /pg_sequence_last_value/, rows: [{ last_value: '303' }] }]
    );
    const [sql] = await buildIdentityResetSQL(adapter, 'shop', 'public', 'orders');
    expect(sql).toBe(
      `SELECT setval(pg_get_serial_sequence('"public"."orders"', 'id'), ` +
        `GREATEST(303, COALESCE((SELECT MAX("id") FROM "public"."orders"), 303)), true);`
    );
  });

  it('moves a descending sequence to the smallest loaded id, not the largest', async () => {
    const adapter = tableDdlAdapter(
      [pk('id', 'integer')],
      [
        identityCatalog,
        { match: /pg_sequence_last_value/, rows: [{ last_value: '98', descending: true }] }
      ]
    );
    const [sql] = await buildIdentityResetSQL(adapter, 'shop', 'public', 'orders');
    expect(sql).toBe(
      `SELECT setval(pg_get_serial_sequence('"public"."orders"', 'id'), ` +
        `LEAST(98, COALESCE((SELECT MIN("id") FROM "public"."orders"), 98)), true);`
    );
  });

  it('falls back to the largest loaded id when the sequence was never used', async () => {
    const adapter = tableDdlAdapter(
      [pk('id', 'integer')],
      [identityCatalog, { match: /pg_sequence_last_value/, rows: [{ last_value: null }] }]
    );
    const [sql] = await buildIdentityResetSQL(adapter, 'shop', 'public', 'orders');
    expect(sql).toContain('COALESCE((SELECT MAX("id") FROM "public"."orders"), 1)');
  });
});

describe('getPgIdentityColumns', () => {
  const plain = {
    attname: 'id',
    attidentity: 'd',
    seqstart: '1',
    seqincrement: '1',
    seqmin: '1',
    seqmax: '2147483647',
    seqcache: '1',
    seqcycle: false,
    type_min: '-2147483648',
    type_max: '2147483647'
  };
  const clauseOf = async (more: Partial<typeof plain>) =>
    (
      await getPgIdentityColumns(
        tableDdlAdapter([], [{ match: /attidentity/, rows: [{ ...plain, ...more }] }]),
        'shop',
        'public',
        'orders'
      )
    ).get('id');

  it('writes the options that a new sequence would not have', async () => {
    expect(await clauseOf({})).toBe('GENERATED BY DEFAULT AS IDENTITY');
    expect(await clauseOf({ attidentity: 'a', seqstart: '10', seqincrement: '2' })).toBe(
      'GENERATED ALWAYS AS IDENTITY (START WITH 10 INCREMENT BY 2)'
    );
    expect(
      await clauseOf({
        seqstart: '-1',
        seqincrement: '-1',
        seqmin: '-2147483648',
        seqmax: '-1',
        seqcache: '20',
        seqcycle: true
      })
    ).toBe('GENERATED BY DEFAULT AS IDENTITY (INCREMENT BY -1 CACHE 20 CYCLE)');
  });
});

describe('buildPostgresTableDdl constraints', () => {
  const constraint = (name: string, definition: string, more = {}) => ({
    name,
    definition,
    index_name: null,
    is_inherited: false,
    is_not_valid: false,
    ...more
  });
  const ddlWith = (
    rows: ReturnType<typeof constraint>[],
    catalog: CatalogRule[] = [],
    indexes: { name: string; columns: string[]; unique: boolean; type: string }[] = []
  ) =>
    buildPostgresTableDdl(
      createFakeAdapter(
        {
          dialect: 'postgresql',
          database: 'shop',
          schemas: ['public'],
          tables: [{ schema: 'public', name: 'orders', columns: [pk('id', 'integer')], indexes }],
          catalog: [{ match: /con\.contype IN/, rows }, ...catalog]
        },
        []
      ),
      'shop',
      'orders',
      'public'
    );

  it('writes each as the server does, and the index of a key only with it', async () => {
    const ddl = await ddlWith(
      [
        constraint('orders_pk', 'PRIMARY KEY (b, a)', { index_name: 'orders_pk' }),
        constraint('one_code', 'UNIQUE (code) DEFERRABLE', { index_name: 'one_code' }),
        constraint('a_or_b', 'CHECK (((a IS NOT NULL) OR (b IS NOT NULL)))')
      ],
      [],
      [
        { name: 'orders_pk', columns: ['b', 'a'], unique: true, type: 'btree' },
        { name: 'one_code', columns: ['code'], unique: true, type: 'btree' },
        { name: 'old_pkey', columns: ['a'], unique: false, type: 'btree' }
      ]
    );
    expect(ddl).toContain('  CONSTRAINT "orders_pk" PRIMARY KEY (b, a),');
    expect(ddl).toContain('  CONSTRAINT "one_code" UNIQUE (code) DEFERRABLE,');
    expect(ddl).toContain('  CONSTRAINT "a_or_b" CHECK (((a IS NOT NULL) OR (b IS NOT NULL)))\n);');
    expect(ddl.match(/CREATE .*INDEX.*/g)).toEqual([
      'CREATE INDEX "old_pkey" ON "public"."orders" ("a");'
    ]);
  });

  it('leaves a check that is not valid for after the rows', async () => {
    const ddl = await ddlWith([
      constraint('orders_pk', 'PRIMARY KEY (id)'),
      constraint('positive', 'CHECK ((id > 0)) NOT VALID', { is_not_valid: true })
    ]);
    expect(ddl).toContain('"orders_pk"');
    expect(ddl).not.toContain('"positive"');
  });

  it('adds to a partition what it does not have from its parent', async () => {
    const partition: CatalogRule = {
      match: /pg_get_partkeydef/,
      rows: [
        {
          relkind: 'r',
          partkeydef: null,
          parent_name: 'all_orders',
          parent_schema: 'public',
          partbound: 'DEFAULT'
        }
      ]
    };
    const ddl = await ddlWith(
      [
        constraint('own', 'PRIMARY KEY (id)'),
        constraint('from_parent', 'CHECK ((id > 0))', { is_inherited: true })
      ],
      [partition]
    );
    expect(ddl).toBe(
      'CREATE TABLE "public"."orders" PARTITION OF "public"."all_orders" DEFAULT;\n' +
        'ALTER TABLE "public"."orders" ADD CONSTRAINT "own" PRIMARY KEY (id);'
    );
  });
});
