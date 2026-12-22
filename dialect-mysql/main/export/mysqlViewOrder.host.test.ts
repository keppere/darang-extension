import { describe, it, expect } from 'vitest';
import {
  extractMysqlTableReferences,
  sortMysqlViewsByDependency,
  sortMysqlViewsWithDefinitions,
  unquoteMysqlIdentifier
} from './mysqlViewOrder';
import { errorMessage } from '@shared/utils/errors';

describe('sortMysqlViewsByDependency', () => {
  it('orders dependent views after their base views', () => {
    const views = [
      { schema: '', name: 'v_a_depends_on_z' },
      { schema: '', name: 'v_z_base' }
    ];
    const usages = [
      {
        viewSchema: 'darang_export_stress',
        viewName: 'v_a_depends_on_z',
        tableSchema: 'darang_export_stress',
        tableName: 'v_z_base'
      }
    ];

    const sorted = sortMysqlViewsByDependency(views, usages);
    expect(sorted.map(v => v.name)).toEqual(['v_z_base', 'v_a_depends_on_z']);
  });

  it('orders multi-level view dependency chains', () => {
    const views = [
      { schema: '', name: 'v_level_3' },
      { schema: '', name: 'v_level_1' },
      { schema: '', name: 'v_level_2' }
    ];
    const usages = [
      { viewSchema: 'db', viewName: 'v_level_3', tableSchema: 'db', tableName: 'v_level_2' },
      { viewSchema: 'db', viewName: 'v_level_2', tableSchema: 'db', tableName: 'v_level_1' }
    ];

    const sorted = sortMysqlViewsByDependency(views, usages);
    expect(sorted.map(v => v.name)).toEqual(['v_level_1', 'v_level_2', 'v_level_3']);
  });

  it('ignores table references in VIEW_TABLE_USAGE', () => {
    const views = [
      { schema: '', name: 'v_on_view' },
      { schema: '', name: 'v_simple' }
    ];
    const usages = [
      { viewSchema: 'db', viewName: 'v_simple', tableSchema: 'db', tableName: 't_types_int' },
      { viewSchema: 'db', viewName: 'v_on_view', tableSchema: 'db', tableName: 'v_simple' }
    ];

    const sorted = sortMysqlViewsByDependency(views, usages);
    expect(sorted.map(v => v.name)).toEqual(['v_simple', 'v_on_view']);
  });

  it('guards against cycles without looping or crashing', () => {
    const views = [
      { schema: '', name: 'v_cycle_a' },
      { schema: '', name: 'v_cycle_b' }
    ];
    const usages = [
      { viewSchema: 'db', viewName: 'v_cycle_a', tableSchema: 'db', tableName: 'v_cycle_b' },
      { viewSchema: 'db', viewName: 'v_cycle_b', tableSchema: 'db', tableName: 'v_cycle_a' }
    ];

    const sorted = sortMysqlViewsByDependency(views, usages);
    expect(sorted).toHaveLength(2);
    expect(sorted.map(v => v.name).sort()).toEqual(['v_cycle_a', 'v_cycle_b']);
  });

  it('handles single or empty views list gracefully', () => {
    expect(sortMysqlViewsByDependency([], [])).toEqual([]);
    expect(sortMysqlViewsByDependency([{ schema: '', name: 'v1' }], [])).toEqual([
      { schema: '', name: 'v1' }
    ]);
  });
});

describe('review follow-ups', () => {
  it('sortMysqlViewsByDependency ignores dependencies on another database', () => {
    const views = [
      { schema: '', name: 'v_users' },
      { schema: '', name: 'v_report' }
    ];
    const usages = [
      // v_users reads a view that lives in ANOTHER database, also called v_report
      { viewName: 'v_users', tableName: 'v_report', viewSchema: 'db1', tableSchema: 'db2' }
    ];
    expect(sortMysqlViewsByDependency(views, usages).map(v => v.name)).toEqual([
      'v_users',
      'v_report'
    ]);
  });
});

describe('unquoteMysqlIdentifier', () => {
  it('strips backticks and unescapes doubled backticks', () => {
    expect(unquoteMysqlIdentifier('`foo`')).toBe('foo');
    expect(unquoteMysqlIdentifier('`foo``bar`')).toBe('foo`bar');
    expect(unquoteMysqlIdentifier('bare_name')).toBe('bare_name');
  });
});

describe('extractMysqlTableReferences', () => {
  const schema = 'darang_test_db';
  const candidates = new Set(['v_a', 'v_b', 'v_c', 't_base']);

  it('extracts direct table and view references', () => {
    const refs = extractMysqlTableReferences(
      'SELECT id, name FROM v_a WHERE id > 0',
      schema,
      candidates
    );
    expect(refs).toEqual(['v_a']);
  });

  it('extracts nested views', () => {
    const refsC = extractMysqlTableReferences('SELECT * FROM v_b', schema, candidates);
    expect(refsC).toEqual(['v_b']);
    const refsB = extractMysqlTableReferences('SELECT * FROM v_a', schema, candidates);
    expect(refsB).toEqual(['v_a']);
  });

  it('extracts qualified names of the same schema and ignores other schemas', () => {
    const sameSchema = extractMysqlTableReferences(
      'SELECT * FROM `darang_test_db`.`v_a` JOIN `other_db`.`v_b`',
      schema,
      candidates
    );
    expect(sameSchema).toEqual(['v_a']);
  });

  it('ignores table names inside string literals and comments', () => {
    const sql = `
      SELECT 'v_a' AS col1, "v_b" AS col2
      FROM t_base
      -- from v_a
      /* JOIN v_b */
    `;
    const refs = extractMysqlTableReferences(sql, schema, candidates);
    expect(refs).toEqual(['t_base']);
  });

  it('handles a view referencing a table with the same name as a column alias', () => {
    // col is aliased AS t_base, and table t_base is also queried
    const sql = 'SELECT t.col AS t_base, v_a.id FROM t_base t JOIN v_a ON t.id = v_a.id';
    const refs = extractMysqlTableReferences(sql, schema, candidates);
    expect(refs.sort()).toEqual(['t_base', 'v_a']);

    // col is aliased AS v_a, but v_a is NOT queried (only t_base is)
    const sqlOnlyAlias = 'SELECT col AS v_a FROM t_base';
    const refsOnlyAlias = extractMysqlTableReferences(sqlOnlyAlias, schema, candidates);
    expect(refsOnlyAlias).toEqual(['t_base']);
  });

  it('extracts identifiers quoted with backticks', () => {
    const sql = 'SELECT `v_a`.`id` AS `id` FROM `darang_test_db`.`v_a`';
    const refs = extractMysqlTableReferences(sql, schema, candidates);
    expect(refs).toEqual(['v_a']);
  });
});

describe('sortMysqlViewsWithDefinitions', () => {
  const schema = 'darang_test_db';

  it('sorts views in topological dependency order (nested views)', () => {
    // Views declared in "wrong" (reverse) order: v_c depends on v_b, v_b depends on v_a
    const views = [
      { schema, name: 'v_c' },
      { schema, name: 'v_b' },
      { schema, name: 'v_a' }
    ];
    const definitions = [
      { viewName: 'v_c', viewDefinition: 'SELECT * FROM `darang_test_db`.`v_b`' },
      { viewName: 'v_b', viewDefinition: 'SELECT * FROM `darang_test_db`.`v_a`' },
      { viewName: 'v_a', viewDefinition: 'SELECT * FROM `darang_test_db`.`t_base`' }
    ];

    const sorted = sortMysqlViewsWithDefinitions(views, schema, definitions);
    expect(sorted.map(v => v.name)).toEqual(['v_a', 'v_b', 'v_c']);
  });

  it('leaves original order and adds warning when a dependency cycle is detected', () => {
    const views = [
      { schema, name: 'v_cycle_1' },
      { schema, name: 'v_cycle_2' }
    ];
    const definitions = [
      { viewName: 'v_cycle_1', viewDefinition: 'SELECT * FROM v_cycle_2' },
      { viewName: 'v_cycle_2', viewDefinition: 'SELECT * FROM v_cycle_1' }
    ];

    const warnings: string[] = [];
    const warn = (ctx: string, err: unknown) => {
      warnings.push(`${ctx}: ${errorMessage(err)}`);
    };

    const sorted = sortMysqlViewsWithDefinitions(views, schema, definitions, warn);
    // Cycle views preserve their original order
    expect(sorted.map(v => v.name)).toEqual(['v_cycle_1', 'v_cycle_2']);
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]).toContain('cycle detected');
  });

  it('leaves original order and adds warning for unparseable view definition', () => {
    const views = [
      { schema, name: 'v_ok' },
      { schema, name: 'v_broken' }
    ];
    // Empty or missing definition
    const definitions = [
      { viewName: 'v_ok', viewDefinition: 'SELECT 1' },
      { viewName: 'v_broken', viewDefinition: null }
    ];

    const warnings: string[] = [];
    const warn = (ctx: string, err: unknown) => {
      warnings.push(`${ctx}: ${errorMessage(err)}`);
    };

    const sorted = sortMysqlViewsWithDefinitions(views, schema, definitions, warn);
    expect(sorted.map(v => v.name)).toEqual(['v_ok', 'v_broken']);
  });

  it('ignores a column that is named like the view itself (no false cycle warning)', () => {
    const views = [
      { schema: 'db', name: 'status' },
      { schema: 'db', name: 'v_other' }
    ];
    const warnings: string[] = [];
    const sorted = sortMysqlViewsWithDefinitions(
      views,
      'db',
      [
        { viewName: 'status', viewDefinition: 'select `t`.`status` AS `status` from `t`' },
        { viewName: 'v_other', viewDefinition: 'select * from `status`' }
      ],
      (ctx, err) => warnings.push(`${ctx}: ${String(err)}`)
    );
    expect(sorted.map(v => v.name)).toEqual(['status', 'v_other']);
    expect(warnings).toEqual([]);
  });
});
