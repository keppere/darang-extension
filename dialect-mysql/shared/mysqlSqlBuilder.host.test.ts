import { describe, it, expect } from 'vitest';
import type { TableDefinition } from '@shared/types/query.types';
import { buildMySQLPreviewSQL } from './mysqlSqlBuilder';
import { buildPreviewSQL } from '@core/sql/previewSql';

describe('buildMySQLPreviewSQL - Partitioning Preview', () => {
  const baseColumns = [
    {
      name: 'id',
      type: 'INT',
      nullable: false,
      isPrimaryKey: true,
      isAutoIncrement: false,
      unsigned: false,
      isUnique: false
    },
    {
      name: 'd',
      type: 'DATE',
      nullable: false,
      isPrimaryKey: false,
      isAutoIncrement: false,
      unsigned: false,
      isUnique: false
    }
  ];

  it('omits partition clause and comment for unpartitioned table', () => {
    const def: TableDefinition = {
      name: 'unpartitioned_tbl',
      columns: baseColumns,
      indexes: [],
      engine: 'InnoDB'
    };

    const sql = buildMySQLPreviewSQL(def, 'create');
    expect(sql).not.toContain('PARTITION BY');
    expect(sql).not.toContain('-- Subpartitions');
    expect(sql).toBe(
      'CREATE TABLE `unpartitioned_tbl` (\n  `id` INT NOT NULL,\n  `d` DATE NOT NULL,\n  PRIMARY KEY (`id`)\n)\nENGINE=InnoDB;'
    );
  });

  it('renders RANGE partitioning with partition bounds and comment', () => {
    const def: TableDefinition = {
      name: 'range_tbl',
      columns: baseColumns,
      indexes: [],
      engine: 'InnoDB',
      partitionInfo: {
        isPartitioned: true,
        strategyDef: 'RANGE (id)',
        partitions: [
          { name: 'p0', bound: 'VALUES LESS THAN (10)' },
          { name: 'p1', bound: 'VALUES LESS THAN (20)' },
          { name: 'pmax', bound: 'VALUES LESS THAN MAXVALUE' }
        ]
      }
    };

    const sql = buildMySQLPreviewSQL(def, 'create');
    expect(sql).toContain('PARTITION BY RANGE (id) (');
    expect(sql).toContain('  PARTITION `p0` VALUES LESS THAN (10),');
    expect(sql).toContain('  PARTITION `p1` VALUES LESS THAN (20),');
    expect(sql).toContain('  PARTITION `pmax` VALUES LESS THAN MAXVALUE');
    expect(sql).toContain(');\n-- Subpartitions and per-partition options are not shown.');
  });

  it('renders LIST partitioning with partition bounds and comment', () => {
    const def: TableDefinition = {
      name: 'list_tbl',
      columns: [
        {
          name: 'id',
          type: 'INT',
          nullable: false,
          isPrimaryKey: true,
          isAutoIncrement: false,
          isUnique: false
        },
        {
          name: 'category_id',
          type: 'INT',
          nullable: false,
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false
        }
      ],
      indexes: [],
      engine: 'InnoDB',
      partitionInfo: {
        isPartitioned: true,
        strategyDef: 'LIST (category_id)',
        partitions: [
          { name: 'p_north', bound: 'VALUES IN (1, 2)' },
          { name: 'p_south', bound: 'VALUES IN (3, 4)' }
        ]
      }
    };

    const sql = buildMySQLPreviewSQL(def, 'create');
    expect(sql).toContain('PARTITION BY LIST (category_id) (');
    expect(sql).toContain('  PARTITION `p_north` VALUES IN (1, 2),');
    expect(sql).toContain('  PARTITION `p_south` VALUES IN (3, 4)');
    expect(sql).toContain(');\n-- Subpartitions and per-partition options are not shown.');
  });

  it('renders HASH partitioning with partition count and comment', () => {
    const def: TableDefinition = {
      name: 'hash_tbl',
      columns: baseColumns,
      indexes: [],
      engine: 'InnoDB',
      partitionInfo: {
        isPartitioned: true,
        strategyDef: 'HASH (id)',
        partitions: [
          { name: 'p0', bound: '—' },
          { name: 'p1', bound: '—' },
          { name: 'p2', bound: '—' },
          { name: 'p3', bound: '—' }
        ]
      }
    };

    const sql = buildMySQLPreviewSQL(def, 'create');
    expect(sql).toContain('PARTITION BY HASH (id) PARTITIONS 4;');
    expect(sql).toContain('\n-- Subpartitions and per-partition options are not shown.');
  });

  it('renders KEY partitioning with partition count and comment', () => {
    const def: TableDefinition = {
      name: 'key_tbl',
      columns: baseColumns,
      indexes: [],
      engine: 'InnoDB',
      partitionInfo: {
        isPartitioned: true,
        strategyDef: 'KEY (id)',
        partitions: [
          { name: 'p0', bound: '—' },
          { name: 'p1', bound: '—' }
        ]
      }
    };

    const sql = buildMySQLPreviewSQL(def, 'create');
    expect(sql).toContain('PARTITION BY KEY (id) PARTITIONS 2;');
    expect(sql).toContain('\n-- Subpartitions and per-partition options are not shown.');
  });

  it('renders expression strategy (YEAR(d)) verbatim', () => {
    const def: TableDefinition = {
      name: 'expr_tbl',
      columns: baseColumns,
      indexes: [],
      engine: 'InnoDB',
      partitionInfo: {
        isPartitioned: true,
        strategyDef: 'RANGE (YEAR(d))',
        partitions: [
          { name: 'p2020', bound: 'VALUES LESS THAN (2020)' },
          { name: 'p2025', bound: 'VALUES LESS THAN (2025)' }
        ]
      }
    };

    const sql = buildMySQLPreviewSQL(def, 'create');
    expect(sql).toContain('PARTITION BY RANGE (YEAR(d)) (');
    expect(sql).toContain('  PARTITION `p2020` VALUES LESS THAN (2020),');
    expect(sql).toContain('  PARTITION `p2025` VALUES LESS THAN (2025)');
    expect(sql).toContain(');\n-- Subpartitions and per-partition options are not shown.');
  });

  it('shows partition preview in edit mode when no changes pending (via buildPreviewSQL)', () => {
    const def: TableDefinition = {
      name: 'edit_tbl',
      columns: baseColumns,
      indexes: [],
      engine: 'InnoDB',
      partitionInfo: {
        isPartitioned: true,
        strategyDef: 'HASH (id)',
        partitions: [
          { name: 'p0', bound: '—' },
          { name: 'p1', bound: '—' }
        ]
      }
    };

    const sql = buildPreviewSQL(def, 'edit', def, 'mysql');
    expect(sql).toContain(
      '-- No pending changes — showing the current table definition for reference.'
    );
    expect(sql).toContain('PARTITION BY HASH (id) PARTITIONS 2;');
    expect(sql).toContain('-- Subpartitions and per-partition options are not shown.');
  });

  it('correctly classifies RANGE (`key_id`) by leading method, not by column name containing "key"', () => {
    const def: TableDefinition = {
      name: 'key_col_tbl',
      columns: [
        {
          name: 'key_id',
          type: 'INT',
          nullable: false,
          isPrimaryKey: true,
          isAutoIncrement: false,
          isUnique: false,
          unsigned: false
        }
      ],
      indexes: [],
      engine: 'InnoDB',
      partitionInfo: {
        isPartitioned: true,
        strategyDef: 'RANGE (`key_id`)',
        partitions: [
          { name: 'p0', bound: 'VALUES LESS THAN (10)' },
          { name: 'p1', bound: 'VALUES LESS THAN (20)' }
        ]
      }
    };

    const sql = buildMySQLPreviewSQL(def, 'create');
    expect(sql).toContain('PARTITION BY RANGE (`key_id`) (');
    expect(sql).toContain('  PARTITION `p0` VALUES LESS THAN (10),');
    expect(sql).toContain('  PARTITION `p1` VALUES LESS THAN (20)');
    expect(sql).not.toContain('PARTITIONS 2;');
  });

  it('correctly classifies RANGE COLUMNS(`hash_col`) by leading method, not by column name containing "hash"', () => {
    const def: TableDefinition = {
      name: 'hash_col_tbl',
      columns: [
        {
          name: 'hash_col',
          type: 'VARCHAR',
          length: '50',
          nullable: false,
          isPrimaryKey: true,
          isAutoIncrement: false,
          isUnique: false,
          unsigned: false
        }
      ],
      indexes: [],
      engine: 'InnoDB',
      partitionInfo: {
        isPartitioned: true,
        strategyDef: 'RANGE COLUMNS(`hash_col`)',
        partitions: [
          { name: 'p0', bound: "VALUES LESS THAN ('m')" },
          { name: 'p1', bound: "VALUES LESS THAN ('z')" }
        ]
      }
    };

    const sql = buildMySQLPreviewSQL(def, 'create');
    expect(sql).toContain('PARTITION BY RANGE COLUMNS(`hash_col`) (');
    expect(sql).toContain("  PARTITION `p0` VALUES LESS THAN ('m'),");
    expect(sql).toContain("  PARTITION `p1` VALUES LESS THAN ('z')");
    expect(sql).not.toContain('PARTITIONS 2;');
  });

  it('correctly classifies LIST (`list_id`) with partition bounds', () => {
    const def: TableDefinition = {
      name: 'list_col_tbl',
      columns: [
        {
          name: 'list_id',
          type: 'INT',
          nullable: false,
          isPrimaryKey: true,
          isAutoIncrement: false,
          isUnique: false,
          unsigned: false
        }
      ],
      indexes: [],
      engine: 'InnoDB',
      partitionInfo: {
        isPartitioned: true,
        strategyDef: 'LIST (`list_id`)',
        partitions: [
          { name: 'p0', bound: 'VALUES IN (1, 2)' },
          { name: 'p1', bound: 'VALUES IN (3, 4)' }
        ]
      }
    };

    const sql = buildMySQLPreviewSQL(def, 'create');
    expect(sql).toContain('PARTITION BY LIST (`list_id`) (');
    expect(sql).toContain('  PARTITION `p0` VALUES IN (1, 2),');
    expect(sql).toContain('  PARTITION `p1` VALUES IN (3, 4)');
  });

  it('renders KEY and LINEAR KEY with no expression as KEY() and LINEAR KEY()', () => {
    const keyDef: TableDefinition = {
      name: 'key_no_expr',
      columns: baseColumns,
      indexes: [],
      engine: 'InnoDB',
      partitionInfo: {
        isPartitioned: true,
        strategyDef: 'KEY',
        partitions: [
          { name: 'p0', bound: '—' },
          { name: 'p1', bound: '—' }
        ]
      }
    };
    expect(buildMySQLPreviewSQL(keyDef, 'create')).toContain('PARTITION BY KEY() PARTITIONS 2;');

    const linearKeyDef: TableDefinition = {
      name: 'linear_key_no_expr',
      columns: baseColumns,
      indexes: [],
      engine: 'InnoDB',
      partitionInfo: {
        isPartitioned: true,
        strategyDef: 'LINEAR KEY',
        partitions: [
          { name: 'p0', bound: '—' },
          { name: 'p1', bound: '—' }
        ]
      }
    };
    expect(buildMySQLPreviewSQL(linearKeyDef, 'create')).toContain(
      'PARTITION BY LINEAR KEY() PARTITIONS 2;'
    );
  });

  it('omits PARTITION clause when partitionBy is set but partitionInfo is absent in create mode', () => {
    const def: TableDefinition = {
      name: 'ai_tool_table',
      columns: baseColumns,
      indexes: [],
      engine: 'InnoDB',
      partitionBy: 'RANGE ("a")'
    };

    const sql = buildMySQLPreviewSQL(def, 'create');
    expect(sql).not.toContain('PARTITION BY');
    expect(sql).not.toContain('-- Subpartitions');
    expect(sql).toBe(
      'CREATE TABLE `ai_tool_table` (\n  `id` INT NOT NULL,\n  `d` DATE NOT NULL,\n  PRIMARY KEY (`id`)\n)\nENGINE=InnoDB;'
    );
  });
});

describe('buildMySQLPreviewSQL partition strategy normalisation', () => {
  it('strips a leading PARTITION BY with irregular whitespace exactly once', () => {
    const def = {
      name: 't',
      columns: [{ name: 'id', type: 'INT', nullable: false, isPrimaryKey: true }],
      indexes: [],
      partitionInfo: {
        isPartitioned: true,
        strategyDef: 'PARTITION   BY\tHASH (`id`)',
        partitions: [{ name: 'p0', bound: '—' }]
      }
    } as unknown as TableDefinition;
    const sql = buildMySQLPreviewSQL(def, 'create');
    expect(sql).toContain('PARTITION BY HASH (`id`) PARTITIONS 1');
    expect(sql).not.toMatch(/PARTITION BY\s+PARTITION/i);
  });
});
