import { describe, it, expect } from 'vitest';
import {
  buildPostgresMaterializedViewDDL,
  buildPostgresRefreshMaterializedView,
  mapPostgresToMysqlDefault,
  mapPostgresToMysqlType,
  sortPostgresViewsByDependency
} from './postgresqlExportSql';

describe('MySQL type map', () => {
  describe('mapPostgresToMysqlType', () => {
    it('should map UUID to char(36)', () => {
      expect(mapPostgresToMysqlType('uuid')).toBe('char(36)');
    });

    it('should map character varying to varchar', () => {
      expect(mapPostgresToMysqlType('character varying(255)')).toBe('varchar(255)');
    });

    it('should map timestamp/timestamptz to datetime', () => {
      expect(mapPostgresToMysqlType('timestamp with time zone')).toBe('datetime');
    });

    it('should map boolean to tinyint(1)', () => {
      expect(mapPostgresToMysqlType('boolean')).toBe('tinyint(1)');
    });

    it('should map bytea to longblob', () => {
      expect(mapPostgresToMysqlType('bytea')).toBe('longblob');
    });

    it('should map jsonb to json', () => {
      expect(mapPostgresToMysqlType('jsonb')).toBe('json');
    });
  });

  describe('mapPostgresToMysqlDefault', () => {
    it('should map nextval sequence defaults to NULL', () => {
      expect(mapPostgresToMysqlDefault("nextval('users_id_seq'::regclass)", 'int')).toBe('NULL');
    });

    it('should clean up type casts in defaults', () => {
      expect(mapPostgresToMysqlDefault("'active'::character varying", 'varchar')).toBe("'active'");
    });
  });
});

describe('buildPostgresMaterializedViewDDL', () => {
  it('builds CREATE MATERIALIZED VIEW WITH NO DATA with proper identifier quoting', () => {
    const ddl = buildPostgresMaterializedViewDDL(
      'public',
      'mv_users',
      'SELECT id, name FROM users'
    );
    expect(ddl).toBe(
      'CREATE MATERIALIZED VIEW "public"."mv_users" AS\nSELECT id, name FROM users\nWITH NO DATA;'
    );
  });

  it('trims trailing semicolons from view body', () => {
    const ddl = buildPostgresMaterializedViewDDL('my_schema', 'mv_active', 'SELECT 1 AS col;  \n;');
    expect(ddl).toBe(
      'CREATE MATERIALIZED VIEW "my_schema"."mv_active" AS\nSELECT 1 AS col\nWITH NO DATA;'
    );
  });

  it('escapes quotes in schema and view names', () => {
    const ddl = buildPostgresMaterializedViewDDL('odd"schema', 'odd"view', 'SELECT 1');
    expect(ddl).toContain('CREATE MATERIALIZED VIEW "odd""schema"."odd""view" AS');
  });

  it('appends index definition statements when provided', () => {
    const ddl = buildPostgresMaterializedViewDDL(
      'public',
      'mv_items',
      'SELECT id, cat FROM items',
      [
        'CREATE UNIQUE INDEX mv_items_uidx ON public.mv_items (id)',
        'CREATE INDEX mv_items_cat_idx ON public.mv_items (cat);'
      ]
    );
    expect(ddl).toBe(
      'CREATE MATERIALIZED VIEW "public"."mv_items" AS\nSELECT id, cat FROM items\nWITH NO DATA;\nCREATE UNIQUE INDEX mv_items_uidx ON public.mv_items (id);\nCREATE INDEX mv_items_cat_idx ON public.mv_items (cat);'
    );
  });
});

describe('buildPostgresRefreshMaterializedView', () => {
  it('builds REFRESH MATERIALIZED VIEW statement with quoted identifiers', () => {
    expect(buildPostgresRefreshMaterializedView('public', 'mv_test')).toBe(
      'REFRESH MATERIALIZED VIEW "public"."mv_test";'
    );
    expect(buildPostgresRefreshMaterializedView('custom"sch', 'mv"name')).toBe(
      'REFRESH MATERIALIZED VIEW "custom""sch"."mv""name";'
    );
  });
});

describe('sortPostgresViewsByDependency', () => {
  it('returns empty array and single-item array as-is', () => {
    expect(sortPostgresViewsByDependency([], [])).toEqual([]);
    expect(sortPostgresViewsByDependency([{ schema: 'public', name: 'v1' }], [])).toEqual([
      { schema: 'public', name: 'v1' }
    ]);
  });

  it('orders a referenced view before the view that depends on it', () => {
    const views = [
      { schema: 'public', name: 'v_child' },
      { schema: 'public', name: 'v_parent' }
    ];
    const deps = [
      {
        referencingSchema: 'public',
        referencingName: 'v_child',
        referencedSchema: 'public',
        referencedName: 'v_parent'
      }
    ];
    const sorted = sortPostgresViewsByDependency(views, deps);
    expect(sorted.map(v => v.name)).toEqual(['v_parent', 'v_child']);
  });

  it('orders plain views and materialized views together across multiple levels', () => {
    // Chain: mv_level3 depends on v_level2 depends on mv_level1
    const views = [
      { schema: 'public', name: 'mv_level3' },
      { schema: 'public', name: 'mv_level1' },
      { schema: 'public', name: 'v_level2' }
    ];
    const deps = [
      {
        referencingSchema: 'public',
        referencingName: 'mv_level3',
        referencedSchema: 'public',
        referencedName: 'v_level2'
      },
      {
        referencingSchema: 'public',
        referencingName: 'v_level2',
        referencedSchema: 'public',
        referencedName: 'mv_level1'
      }
    ];
    const sorted = sortPostgresViewsByDependency(views, deps);
    expect(sorted.map(v => v.name)).toEqual(['mv_level1', 'v_level2', 'mv_level3']);
  });

  it('handles diamond dependencies correctly', () => {
    // base -> left -> top
    // base -> right -> top
    const views = [
      { schema: 'public', name: 'top' },
      { schema: 'public', name: 'left' },
      { schema: 'public', name: 'base' },
      { schema: 'public', name: 'right' }
    ];
    const deps = [
      {
        referencingSchema: 'public',
        referencingName: 'left',
        referencedSchema: 'public',
        referencedName: 'base'
      },
      {
        referencingSchema: 'public',
        referencingName: 'right',
        referencedSchema: 'public',
        referencedName: 'base'
      },
      {
        referencingSchema: 'public',
        referencingName: 'top',
        referencedSchema: 'public',
        referencedName: 'left'
      },
      {
        referencingSchema: 'public',
        referencingName: 'top',
        referencedSchema: 'public',
        referencedName: 'right'
      }
    ];
    const sorted = sortPostgresViewsByDependency(views, deps);
    const names = sorted.map(v => v.name);
    expect(names.indexOf('base')).toBeLessThan(names.indexOf('left'));
    expect(names.indexOf('base')).toBeLessThan(names.indexOf('right'));
    expect(names.indexOf('left')).toBeLessThan(names.indexOf('top'));
    expect(names.indexOf('right')).toBeLessThan(names.indexOf('top'));
  });

  it('ignores dependencies not in the exported view set', () => {
    const views = [
      { schema: 'public', name: 'v1' },
      { schema: 'public', name: 'v2' }
    ];
    const deps = [
      {
        referencingSchema: 'public',
        referencingName: 'v1',
        referencedSchema: 'public',
        referencedName: 'underlying_table'
      }
    ];
    const sorted = sortPostgresViewsByDependency(views, deps);
    expect(sorted.map(v => v.name)).toEqual(['v1', 'v2']);
  });
});
