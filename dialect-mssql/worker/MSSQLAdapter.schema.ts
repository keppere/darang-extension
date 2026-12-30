// ──────────────────────────────────────────────
// MSSQLAdapter — Schema inspection: databases, schemas, tables, columns,
// indexes, foreign keys, check constraints, primary keys, sequences, collations.
// ──────────────────────────────────────────────

import type {
  TableInfo,
  ColumnInfo,
  IndexInfo,
  ForeignKeyInfo,
  CheckConstraintDefinition,
  SequenceInfo
} from '@shared/types/query.types';
import type { MSSQLAdapter } from './MSSQLAdapter';
import { explainDatabaseInUse } from './mssqlErrors';
import { formatMssqlType } from './mssqlTypes';

export interface MSSQLAdapterSchemaMixin {
  hasLedgerColumn?: boolean;
  getDatabases(): Promise<string[]>;
  getSchemas(database: string, includeSystemSchemas?: boolean): Promise<string[]>;
  getTables(database: string, schema?: string): Promise<TableInfo[]>;
  getColumns(database: string, table: string, schema?: string): Promise<ColumnInfo[]>;
  getIndexes(database: string, table: string, schema?: string): Promise<IndexInfo[]>;
  getForeignKeys(database: string, table: string, schema?: string): Promise<ForeignKeyInfo[]>;
  getCheckConstraints(
    database: string,
    table: string,
    schema?: string
  ): Promise<CheckConstraintDefinition[]>;
  getPrimaryKeys(database: string, table: string, schema?: string): Promise<string[]>;
  getSequences(database: string, schema?: string): Promise<SequenceInfo[]>;
  getCollations(): Promise<string[]>;
  createDatabase(name: string, collation?: string): Promise<void>;
  dropDatabase(name: string): Promise<void>;
  editDatabase(oldName: string, newName: string, collation?: string): Promise<void>;
}

export function resolveSchema(
  database?: string,
  schema?: string,
  fallback: string = 'dbo'
): string {
  if (schema) return schema;
  if (database && database.includes('::')) return database.split('::')[1];
  return fallback;
}

/** Strips a `physicalDb::schema` compound key (the convention other schema-having adapters use
 *  for `query()`'s `database` argument) down to the physical database name for pool/session
 *  selection — `resolveSchema` above already extracts the schema half of the same string. */
export function resolvePhysicalDatabase(database?: string): string {
  if (database && database.includes('::')) return database.split('::')[0];
  return database || 'master';
}

/** SQL Server collation names are `[A-Za-z0-9_]+` — no quoting mechanism exists for them in
 *  `COLLATE <name>` DDL, so they're validated against a strict whitelist instead of parameterised. */
function assertValidCollationName(collation: string): void {
  if (!/^[A-Za-z0-9_]+$/.test(collation)) {
    throw new Error(`Invalid collation name: ${collation}`);
  }
}

function mapReferentialAction(action: string): string {
  switch (action) {
    case 'CASCADE':
      return 'CASCADE';
    case 'SET_NULL':
      return 'SET NULL';
    case 'SET_DEFAULT':
      return 'SET DEFAULT';
    case 'NO_ACTION':
    default:
      return 'NO ACTION';
  }
}

/**
 * What an XML or spatial index needs after its column list so it can be re-created:
 * `USING XML INDEX [primary] FOR PATH` for a secondary XML index, and the tessellation
 * (`USING GEOMETRY_AUTO_GRID WITH (BOUNDING_BOX = (…))`, grid levels, cells per object) for a spatial one.
 */
export function indexCreateOptions(row: {
  type_desc: string;
  using_xml_index_id?: number | null;
  secondary_type_desc?: string | null;
  xml_parent_name?: string | null;
  tessellation_scheme?: string | null;
  bounding_box_xmin?: number | null;
  bounding_box_ymin?: number | null;
  bounding_box_xmax?: number | null;
  bounding_box_ymax?: number | null;
  level_1_grid_desc?: string | null;
  level_2_grid_desc?: string | null;
  level_3_grid_desc?: string | null;
  level_4_grid_desc?: string | null;
  cells_per_object?: number | null;
}): string | undefined {
  if (row.type_desc === 'XML' && row.using_xml_index_id && row.xml_parent_name) {
    const parent = `[${row.xml_parent_name.replace(/]/g, ']]')}]`;
    return `USING XML INDEX ${parent}${row.secondary_type_desc ? ` FOR ${row.secondary_type_desc}` : ''}`;
  }
  if (row.type_desc === 'SPATIAL' && row.tessellation_scheme) {
    const scheme = row.tessellation_scheme;
    const withParts: string[] = [];
    if (
      scheme.startsWith('GEOMETRY') &&
      row.bounding_box_xmin !== null &&
      row.bounding_box_xmin !== undefined
    ) {
      withParts.push(
        `BOUNDING_BOX = (${row.bounding_box_xmin}, ${row.bounding_box_ymin}, ${row.bounding_box_xmax}, ${row.bounding_box_ymax})`
      );
    }
    if (!scheme.endsWith('AUTO_GRID')) {
      const levels = [
        row.level_1_grid_desc,
        row.level_2_grid_desc,
        row.level_3_grid_desc,
        row.level_4_grid_desc
      ]
        .map((d, i) => (d ? `LEVEL_${i + 1} = ${d}` : null))
        .filter(Boolean);
      if (levels.length > 0) withParts.push(`GRIDS = (${levels.join(', ')})`);
    }
    if (row.cells_per_object) withParts.push(`CELLS_PER_OBJECT = ${row.cells_per_object}`);
    return `USING ${scheme}${withParts.length > 0 ? ` WITH (${withParts.join(', ')})` : ''}`;
  }
  return undefined;
}

export const mssqlAdapterSchemaMixin: MSSQLAdapterSchemaMixin = {
  async getDatabases(this: MSSQLAdapter): Promise<string[]> {
    const sql = `SELECT name FROM sys.databases WHERE state_desc = 'ONLINE' AND HAS_DBACCESS(name) = 1 ORDER BY name;`;
    const res = await this.query<{ name: string }>(sql);
    return res.rows.map(r => r.name);
  },

  async getSchemas(
    this: MSSQLAdapter,
    database: string,
    includeSystemSchemas = false
  ): Promise<string[]> {
    const filter = includeSystemSchemas
      ? ''
      : `WHERE LOWER(name) NOT IN ('sys', 'information_schema', 'guest') AND LOWER(name) NOT LIKE 'db[_]%'`;
    const sql = `SELECT name FROM sys.schemas ${filter} ORDER BY name;`;
    const res = await this.query<{ name: string }>(sql, [], resolvePhysicalDatabase(database));
    return res.rows.map(r => r.name);
  },

  async getTables(this: MSSQLAdapter, database: string, schema?: string): Promise<TableInfo[]> {
    const targetSchema = resolveSchema(database, schema, this.defaultSchema);

    let hasLedger = this.hasLedgerColumn;
    if (hasLedger === undefined) {
      try {
        const probeRes = await this.query<{ has_col: number }>(
          `SELECT 1 AS has_col FROM sys.columns WHERE object_id = OBJECT_ID('sys.tables') AND name = 'ledger_type';`,
          [],
          resolvePhysicalDatabase(database)
        );
        hasLedger = probeRes.rows.length > 0;
      } catch {
        hasLedger = false;
      }
      this.hasLedgerColumn = hasLedger;
    }

    const ledgerSelect = hasLedger ? 't.ledger_type' : 'CAST(NULL AS INT) AS ledger_type';

    const sql = `
      SELECT
        t.name,
        'table' AS type,
        p.row_count,
        CAST(ep.value AS NVARCHAR(MAX)) AS comment,
        t.temporal_type,
        ht.name AS history_table_name,
        t.is_memory_optimized,
        ${ledgerSelect}
      FROM sys.tables t
      JOIN sys.schemas s ON s.schema_id = t.schema_id
      LEFT JOIN (
        SELECT object_id, SUM(rows) AS row_count
        FROM sys.partitions
        WHERE index_id IN (0, 1)
        GROUP BY object_id
      ) p ON p.object_id = t.object_id
      LEFT JOIN sys.tables ht ON ht.object_id = t.history_table_id
      LEFT JOIN sys.extended_properties ep ON ep.major_id = t.object_id
        AND ep.minor_id = 0
        AND ep.class = 1
        AND ep.name = 'MS_Description'
      WHERE s.name = @__p1
      UNION ALL
      SELECT
        v.name,
        'view' AS type,
        CAST(NULL AS BIGINT) AS row_count,
        CAST(ep.value AS NVARCHAR(MAX)) AS comment,
        0 AS temporal_type,
        NULL AS history_table_name,
        0 AS is_memory_optimized,
        CAST(NULL AS INT) AS ledger_type
      FROM sys.views v
      JOIN sys.schemas s ON s.schema_id = v.schema_id
      LEFT JOIN sys.extended_properties ep ON ep.major_id = v.object_id
        AND ep.minor_id = 0
        AND ep.class = 1
        AND ep.name = 'MS_Description'
      WHERE s.name = @__p1
      ORDER BY name;
    `;

    const res = await this.query<{
      name: string;
      type: string;
      row_count: number | string | null;
      comment: string | null;
      temporal_type: number;
      history_table_name: string | null;
      is_memory_optimized: boolean | number;
      ledger_type: number | null;
    }>(sql, [targetSchema], resolvePhysicalDatabase(database));

    return res.rows.map(r => {
      let temporalType: TableInfo['temporalType'];
      if (r.temporal_type === 1) {
        temporalType = 'HISTORY';
      } else if (r.temporal_type === 2) {
        temporalType = 'SYSTEM_VERSIONED_TEMPORAL_TABLE';
      }

      const isMemoryOptimized = Boolean(r.is_memory_optimized);
      const isLedgerTable = r.ledger_type != null && r.ledger_type > 0 ? true : undefined;

      return {
        name: r.name,
        type: (r.type === 'view' ? 'view' : 'table') as TableInfo['type'],
        rowCount: r.row_count != null ? Number(r.row_count) : undefined,
        comment: r.comment || undefined,
        temporalType,
        historyTableName: r.history_table_name || undefined,
        isMemoryOptimized: isMemoryOptimized ? true : undefined,
        isLedgerTable
      };
    });
  },

  async getColumns(
    this: MSSQLAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<ColumnInfo[]> {
    const targetSchema = resolveSchema(database, schema, this.defaultSchema);

    const sql = `
      SELECT
        c.name AS column_name,
        c.column_id,
        c.is_nullable,
        c.max_length,
        c.precision,
        c.scale,
        c.collation_name,
        c.is_identity,
        c.is_computed,
        c.is_rowguidcol,
        c.generated_always_type,
        bt.name AS base_type_name,
        t.name AS user_type_name,
        t.is_user_defined,
        CAST(ic.seed_value AS VARCHAR(64)) AS identity_seed,
        CAST(ic.increment_value AS VARCHAR(64)) AS identity_increment,
        cc.definition AS computed_definition,
        cc.is_persisted,
        dc.name AS default_constraint_name,
        dc.definition AS default_definition,
        CAST(ep.value AS NVARCHAR(MAX)) AS comment,
        CASE WHEN pk.column_id IS NOT NULL THEN 1 ELSE 0 END AS is_primary_key
      FROM sys.columns c
      JOIN sys.objects tbl ON tbl.object_id = c.object_id AND tbl.type IN ('U', 'V')
      JOIN sys.schemas s ON s.schema_id = tbl.schema_id
      JOIN sys.types t ON t.user_type_id = c.user_type_id
      -- LEFT JOIN: CLR/spatial types (geometry, geography, hierarchyid) share system_type_id 240
      -- with no self-referencing row (user_type_id = system_type_id = 240) in sys.types, which
      -- silently dropped the whole column under an INNER JOIN here. The base_type_name/user_type_name
      -- fallback below covers the resulting NULL.
      LEFT JOIN sys.types bt ON bt.user_type_id = c.system_type_id AND bt.is_user_defined = 0
      LEFT JOIN sys.identity_columns ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id
      LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
      LEFT JOIN sys.default_constraints dc ON dc.object_id = c.default_object_id
      LEFT JOIN sys.extended_properties ep ON ep.major_id = c.object_id
        AND ep.minor_id = c.column_id
        AND ep.class = 1
        AND ep.name = 'MS_Description'
      LEFT JOIN (
        SELECT ic_pk.object_id, ic_pk.column_id
        FROM sys.indexes i_pk
        JOIN sys.index_columns ic_pk ON ic_pk.object_id = i_pk.object_id AND ic_pk.index_id = i_pk.index_id
        WHERE i_pk.is_primary_key = 1
      ) pk ON pk.object_id = c.object_id AND pk.column_id = c.column_id
      WHERE s.name = @__p1 AND tbl.name = @__p2
      ORDER BY c.column_id;
    `;

    const res = await this.query<{
      column_name: string;
      column_id: number;
      is_nullable: boolean;
      max_length: number;
      precision: number;
      scale: number;
      collation_name: string | null;
      is_identity: boolean;
      is_computed: boolean;
      is_rowguidcol: boolean;
      generated_always_type: number | null;
      base_type_name: string;
      user_type_name: string;
      is_user_defined: boolean;
      identity_seed: string | null;
      identity_increment: string | null;
      computed_definition: string | null;
      is_persisted: boolean;
      default_constraint_name: string | null;
      default_definition: string | null;
      comment: string | null;
      is_primary_key: number;
    }>(sql, [targetSchema, table], resolvePhysicalDatabase(database));

    return res.rows.map(r => {
      const isIdentity = Boolean(r.is_identity);
      const isComputed = Boolean(r.is_computed);
      const isPersisted = Boolean(r.is_persisted);
      const isPrimaryKey = Boolean(r.is_primary_key);

      const displayType = formatMssqlType(
        r.base_type_name || r.user_type_name,
        r.max_length,
        r.precision,
        r.scale
      );

      return {
        name: r.column_name,
        type: displayType,
        nullable: Boolean(r.is_nullable),
        defaultValue: isComputed ? undefined : r.default_definition || undefined,
        isPrimaryKey,
        isAutoIncrement: isIdentity,
        comment: r.comment || undefined,
        collation: r.collation_name || undefined,
        isGenerated: isComputed ? true : undefined,
        generationExpression: isComputed ? r.computed_definition || undefined : undefined,
        generationType: isComputed ? (isPersisted ? 'STORED' : 'VIRTUAL') : undefined,
        defaultConstraintName: r.default_constraint_name || undefined,
        isRowGuidCol: r.is_rowguidcol ? true : undefined,
        isPeriodColumn: r.generated_always_type ? true : undefined,
        identitySeed: isIdentity && r.identity_seed != null ? String(r.identity_seed) : undefined,
        identityIncrement:
          isIdentity && r.identity_increment != null ? String(r.identity_increment) : undefined
      };
    });
  },

  async getIndexes(
    this: MSSQLAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<IndexInfo[]> {
    const targetSchema = resolveSchema(database, schema, this.defaultSchema);

    const sql = `
      SELECT
        i.index_id,
        i.name AS index_name,
        i.type_desc,
        i.is_unique,
        i.is_primary_key,
        i.is_unique_constraint,
        i.has_filter,
        i.filter_definition,
        i.is_disabled,
        xi.using_xml_index_id,
        xi.secondary_type_desc,
        pxi.name AS xml_parent_name,
        sit.tessellation_scheme,
        sit.bounding_box_xmin, sit.bounding_box_ymin, sit.bounding_box_xmax, sit.bounding_box_ymax,
        sit.level_1_grid_desc, sit.level_2_grid_desc, sit.level_3_grid_desc, sit.level_4_grid_desc,
        sit.cells_per_object,
        ic.key_ordinal,
        ic.is_descending_key,
        ic.is_included_column,
        c.name AS column_name
      FROM sys.indexes i
      JOIN sys.objects t ON t.object_id = i.object_id AND t.type IN ('U', 'V')
      JOIN sys.schemas s ON s.schema_id = t.schema_id
      JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
      JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
      LEFT JOIN sys.xml_indexes xi ON xi.object_id = i.object_id AND xi.index_id = i.index_id
      LEFT JOIN sys.indexes pxi ON pxi.object_id = xi.object_id AND pxi.index_id = xi.using_xml_index_id
      LEFT JOIN sys.spatial_index_tessellations sit ON sit.object_id = i.object_id AND sit.index_id = i.index_id
      WHERE s.name = @__p1 AND t.name = @__p2 AND i.index_id > 0
      ORDER BY i.index_id, ic.is_included_column, ic.key_ordinal, ic.index_column_id;
    `;

    const res = await this.query<{
      index_id: number;
      index_name: string;
      type_desc: string;
      is_unique: boolean;
      is_primary_key: boolean;
      is_unique_constraint: boolean;
      has_filter: boolean;
      filter_definition: string | null;
      is_disabled: boolean;
      using_xml_index_id: number | null;
      secondary_type_desc: string | null;
      xml_parent_name: string | null;
      tessellation_scheme: string | null;
      bounding_box_xmin: number | null;
      bounding_box_ymin: number | null;
      bounding_box_xmax: number | null;
      bounding_box_ymax: number | null;
      level_1_grid_desc: string | null;
      level_2_grid_desc: string | null;
      level_3_grid_desc: string | null;
      level_4_grid_desc: string | null;
      cells_per_object: number | null;
      key_ordinal: number;
      is_descending_key: boolean;
      is_included_column: boolean;
      column_name: string;
    }>(sql, [targetSchema, table], resolvePhysicalDatabase(database));

    const indexMap = new Map<
      number,
      {
        name: string;
        unique: boolean;
        type: string;
        isPrimaryKey: boolean;
        isUniqueConstraint: boolean;
        filterDefinition?: string;
        isDisabled: boolean;
        isPrimaryXml: boolean;
        createOptions?: string;
        keyColumns: { name: string; descending: boolean }[];
        includeColumns: string[];
      }
    >();

    for (const row of res.rows) {
      let entry = indexMap.get(row.index_id);
      if (!entry) {
        entry = {
          name: row.index_name,
          unique: Boolean(row.is_unique),
          type: row.type_desc,
          isPrimaryKey: Boolean(row.is_primary_key),
          isUniqueConstraint: Boolean(row.is_unique_constraint),
          filterDefinition:
            row.has_filter && row.filter_definition ? row.filter_definition : undefined,
          isDisabled: Boolean(row.is_disabled),
          isPrimaryXml: row.type_desc === 'XML' && !row.using_xml_index_id,
          createOptions: indexCreateOptions(row),
          keyColumns: [],
          includeColumns: []
        };
        indexMap.set(row.index_id, entry);
      }

      // The server adds the column that a partitioned table is divided by to its indexes: nobody wrote it as a key.
      if (
        !row.is_included_column &&
        row.key_ordinal === 0 &&
        /^(?:NON)?CLUSTERED$/.test(entry.type)
      ) {
        continue;
      }
      if (row.is_included_column) {
        entry.includeColumns.push(row.column_name);
      } else {
        entry.keyColumns.push({
          name: row.column_name,
          descending: Boolean(row.is_descending_key)
        });
      }
    }

    return Array.from(indexMap.values()).map(idx => {
      const hasDesc = idx.keyColumns.some(k => k.descending);
      return {
        name: idx.name,
        columns: idx.keyColumns.map(k => k.name),
        unique: idx.unique,
        type: idx.type,
        descending: hasDesc ? idx.keyColumns.map(k => k.descending) : undefined,
        isPrimaryKey: idx.isPrimaryKey ? true : undefined,
        isUniqueConstraint: idx.isUniqueConstraint ? true : undefined,
        filterDefinition: idx.filterDefinition,
        isDisabled: idx.isDisabled ? true : undefined,
        includeColumns: idx.includeColumns.length > 0 ? idx.includeColumns : undefined,
        isPrimaryXml: idx.isPrimaryXml ? true : undefined,
        createOptions: idx.createOptions
      };
    });
  },

  async getForeignKeys(
    this: MSSQLAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<ForeignKeyInfo[]> {
    const targetSchema = resolveSchema(database, schema, this.defaultSchema);

    const sql = `
      SELECT
        fk.name AS constraint_name,
        pc.name AS column_name,
        rt.name AS referenced_table,
        rs.name AS referenced_schema,
        rc.name AS referenced_column,
        fk.delete_referential_action_desc,
        fk.update_referential_action_desc,
        fk.is_disabled,
        fk.is_not_trusted,
        fk.is_not_for_replication
      FROM sys.foreign_keys fk
      JOIN sys.tables t ON t.object_id = fk.parent_object_id
      JOIN sys.schemas s ON s.schema_id = t.schema_id
      JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
      JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
      JOIN sys.tables rt ON rt.object_id = fkc.referenced_object_id
      JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
      JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
      WHERE s.name = @__p1 AND t.name = @__p2
      ORDER BY fk.name, fkc.constraint_column_id;
    `;

    const res = await this.query<{
      constraint_name: string;
      column_name: string;
      referenced_table: string;
      referenced_schema: string;
      referenced_column: string;
      delete_referential_action_desc: string;
      update_referential_action_desc: string;
      is_disabled: boolean;
      is_not_trusted: boolean;
      is_not_for_replication: boolean;
    }>(sql, [targetSchema, table], resolvePhysicalDatabase(database));

    return res.rows.map(r => ({
      name: r.constraint_name,
      column: r.column_name,
      referencedTable: r.referenced_table,
      referencedSchema: r.referenced_schema,
      referencedColumn: r.referenced_column,
      onDelete: mapReferentialAction(r.delete_referential_action_desc),
      onUpdate: mapReferentialAction(r.update_referential_action_desc),
      isDisabled: r.is_disabled ? true : undefined,
      isNotTrusted: r.is_not_trusted ? true : undefined,
      attributes: r.is_not_for_replication ? 'NOT FOR REPLICATION' : undefined
    }));
  },

  async getCheckConstraints(
    this: MSSQLAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<CheckConstraintDefinition[]> {
    const targetSchema = resolveSchema(database, schema, this.defaultSchema);

    const sql = `
      SELECT
        cc.name,
        cc.definition AS expression,
        cc.is_disabled
      FROM sys.check_constraints cc
      JOIN sys.tables t ON t.object_id = cc.parent_object_id
      JOIN sys.schemas s ON s.schema_id = t.schema_id
      WHERE s.name = @__p1 AND t.name = @__p2
      ORDER BY cc.name;
    `;

    const res = await this.query<{
      name: string;
      expression: string;
      is_disabled: boolean;
    }>(sql, [targetSchema, table], resolvePhysicalDatabase(database));

    return res.rows.map(r => ({
      name: r.name,
      expression: r.expression,
      enforced: !r.is_disabled
    }));
  },

  async getPrimaryKeys(
    this: MSSQLAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<string[]> {
    const targetSchema = resolveSchema(database, schema, this.defaultSchema);

    const sql = `
      SELECT
        c.name AS column_name
      FROM sys.indexes i
      JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
      JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
      JOIN sys.tables t ON t.object_id = i.object_id
      JOIN sys.schemas s ON s.schema_id = t.schema_id
      WHERE s.name = @__p1 AND t.name = @__p2 AND i.is_primary_key = 1
      ORDER BY ic.key_ordinal;
    `;

    const res = await this.query<{ column_name: string }>(
      sql,
      [targetSchema, table],
      resolvePhysicalDatabase(database)
    );
    return res.rows.map(r => r.column_name);
  },

  async getSequences(
    this: MSSQLAdapter,
    database: string,
    schema?: string
  ): Promise<SequenceInfo[]> {
    const targetSchema = schema || (database.includes('::') ? database.split('::')[1] : undefined);

    const filter = targetSchema ? 'WHERE s.name = @__p1' : '';
    const params = targetSchema ? [targetSchema] : [];

    const sql = `
      SELECT
        sq.name,
        t.name AS data_type,
        CAST(sq.start_value AS VARCHAR(64)) AS start_value,
        CAST(sq.minimum_value AS VARCHAR(64)) AS minimum_value,
        CAST(sq.maximum_value AS VARCHAR(64)) AS maximum_value,
        CAST(sq.increment AS VARCHAR(64)) AS increment_by,
        sq.is_cycling
      FROM sys.sequences sq
      JOIN sys.schemas s ON s.schema_id = sq.schema_id
      JOIN sys.types t ON t.user_type_id = sq.user_type_id
      ${filter}
      ORDER BY sq.name;
    `;

    const res = await this.query<{
      name: string;
      data_type: string;
      start_value: string | null;
      minimum_value: string | null;
      maximum_value: string | null;
      increment_by: string | null;
      is_cycling: boolean;
    }>(sql, params, resolvePhysicalDatabase(database));

    return res.rows.map(r => ({
      name: r.name,
      dataType: r.data_type,
      startValue: r.start_value != null ? String(r.start_value) : undefined,
      minValue: r.minimum_value != null ? String(r.minimum_value) : undefined,
      maxValue: r.maximum_value != null ? String(r.maximum_value) : undefined,
      incrementBy: r.increment_by != null ? String(r.increment_by) : undefined,
      cycle: Boolean(r.is_cycling)
    }));
  },

  async getCollations(this: MSSQLAdapter): Promise<string[]> {
    const res = await this.query<{ name: string }>(
      `SELECT name FROM sys.fn_helpcollations() ORDER BY name;`
    );
    return res.rows.map(r => r.name);
  },

  async createDatabase(this: MSSQLAdapter, name: string, collation?: string): Promise<void> {
    if (collation) assertValidCollationName(collation);
    const dbName = resolvePhysicalDatabase(name);
    const qName = this.quoteIdentifier(dbName);
    const coll = collation ? ` COLLATE ${collation}` : '';
    await this.query(`CREATE DATABASE ${qName}${coll};`, [], 'master');
  },

  async dropDatabase(this: MSSQLAdapter, name: string): Promise<void> {
    const dbName = resolvePhysicalDatabase(name);
    await this.withExclusiveDatabase(dbName, async () => {
      await this.query(`DROP DATABASE ${this.quoteIdentifier(dbName)};`, [], 'master');
      return dbName;
    });
  },

  async editDatabase(
    this: MSSQLAdapter,
    oldName: string,
    newName: string,
    collation?: string
  ): Promise<void> {
    if (collation) assertValidCollationName(collation);
    const isRename = oldName !== newName && Boolean(newName);
    if (!isRename && !collation) return;
    const alter = (change: string) =>
      this.query(`ALTER DATABASE ${this.quoteIdentifier(oldName)} ${change};`, [], 'master');
    try {
      await this.withExclusiveDatabase(oldName, async () => {
        // First, so that a refused collation leaves the name as every caller still knows it.
        if (collation) await alter(`COLLATE ${collation}`);
        if (!isRename) return oldName;
        await alter(`MODIFY NAME = ${this.quoteIdentifier(newName)}`);
        this.followRename(oldName, newName);
        return newName;
      });
    } catch (err) {
      throw explainDatabaseInUse(err, oldName);
    }
  }
};
