// ──────────────────────────────────────────────
// PostgreSQLAdapter — Table management: createTable, dropTable, editTable.
// ──────────────────────────────────────────────

import type {
  TableDefinition,
  ColumnDefinition,
  ForeignKeyDefinition,
  PartitionedTableInfo
} from '@shared/types/query.types';
import type { PostgreSQLAdapter } from './PostgreSQLAdapter';
import {
  parsePostgresFormatType,
  canonicalizePostgresType
} from '@ext/dialect-postgresql/shared/postgresTypeParsing';
import { stripPostgresDefaultCast } from '@ext/dialect-postgresql/shared/postgresDefaultValue';
import { log as rootLog } from '@host/worker/log';

const log = rootLog.child('postgresql');

export interface PostgreSQLAdapterTableMixin {
  createTable(database: string, definition: TableDefinition, schema?: string): Promise<void>;
  dropTable(database: string, table: string, schema?: string): Promise<void>;
  editTable(
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema?: string
  ): Promise<void>;
  getPartitionInfo(database: string, table: string, schema?: string): Promise<PartitionedTableInfo>;
  createTablePartition(
    database: string,
    parentTable: string,
    partitionName: string,
    forValuesClause: string,
    schema?: string
  ): Promise<void>;
  dropTablePartition(
    database: string,
    parentTable: string,
    partitionName: string,
    schema?: string
  ): Promise<void>;
}

// Recognized built-in Postgres type keywords. Anything outside this set is treated as a
// user-defined type (enum/composite/domain) — see formatColumnType below.
const PG_BUILTIN_TYPES = new Set([
  'INT',
  'INTEGER',
  'SMALLINT',
  'BIGINT',
  'SERIAL',
  'BIGSERIAL',
  'SMALLSERIAL',
  'NUMERIC',
  'DECIMAL',
  'REAL',
  'DOUBLE PRECISION',
  'MONEY',
  'VARCHAR',
  'CHARACTER VARYING',
  'CHAR',
  'CHARACTER',
  'TEXT',
  'DATE',
  'TIME',
  'TIMETZ',
  'TIMESTAMP',
  'TIMESTAMPTZ',
  'TIMESTAMP WITHOUT TIME ZONE',
  'TIMESTAMP WITH TIME ZONE',
  'TIME WITHOUT TIME ZONE',
  'TIME WITH TIME ZONE',
  'INTERVAL',
  'BIT',
  'BIT VARYING',
  'BOOLEAN',
  'BOOL',
  'JSON',
  'JSONB',
  'BYTEA',
  'UUID',
  'INET',
  'CIDR',
  'MACADDR',
  'MACADDR8',
  'XML',
  'OID',
  'PG_LSN',
  // Range types — the common column type for exclusion constraints (e.g. EXCLUDE USING
  // gist (room_id WITH =, during WITH &&) on a tsrange/daterange column).
  'INT4RANGE',
  'INT8RANGE',
  'NUMRANGE',
  'TSRANGE',
  'TSTZRANGE',
  'DATERANGE',
  'INT4MULTIRANGE',
  'INT8MULTIRANGE',
  'NUMMULTIRANGE',
  'TSMULTIRANGE',
  'TSTZMULTIRANGE',
  'DATEMULTIRANGE',
  // Geometric types
  'POINT',
  'LINE',
  'LSEG',
  'BOX',
  'PATH',
  'POLYGON',
  'CIRCLE',
  // Text search types
  'TSVECTOR',
  'TSQUERY'
]);

/**
 * Renders a column's base type for use in DDL. Built-ins are emitted as their bare
 * uppercase keyword (case-insensitive, no quoting needed). Anything else is assumed to be
 * a user-defined type (an enum created via CREATE TYPE, a composite, or a domain) and gets
 * quoted to preserve its exact case — Postgres folds an unquoted identifier to lowercase,
 * which would fail to resolve a type whose name was created with any uppercase letters.
 */
function formatColumnType(this: PostgreSQLAdapter, rawType: string): string {
  const upper = rawType.toUpperCase();
  if (PG_BUILTIN_TYPES.has(upper)) return upper;
  return this.quoteIdentifier(rawType);
}

function buildColumnSQL(this: PostgreSQLAdapter, col: ColumnDefinition): string {
  const q = (n: string) => this.quoteIdentifier(n);
  const isBuiltin = PG_BUILTIN_TYPES.has(col.type.toUpperCase());
  let colType = formatColumnType.call(this, col.type);

  const integerTypes = [
    'INT',
    'INTEGER',
    'SMALLINT',
    'BIGINT',
    'SERIAL',
    'BIGSERIAL',
    'SMALLSERIAL'
  ];
  if (col.isAutoIncrement && isBuiltin) {
    if (colType === 'INTEGER' || colType === 'INT') {
      colType = 'SERIAL';
    } else if (colType === 'BIGINT') {
      colType = 'BIGSERIAL';
    } else if (colType === 'SMALLINT') {
      colType = 'SMALLSERIAL';
    }
  } else if (isBuiltin && col.length && !integerTypes.includes(colType)) {
    colType += `(${col.length})`;
  }
  if (col.isArray) colType += '[]';

  let sql = `${q(col.name)} ${colType}`;

  if (col.isGenerated && col.generationExpression) {
    sql += ` GENERATED ALWAYS AS (${col.generationExpression}) STORED`;
  } else {
    // The SERIAL family always expands to "... NOT NULL DEFAULT nextval(...)" — an explicit
    // NULL here (e.g. a freshly added column that was never toggled Not Null) conflicts with
    // that implicit NOT NULL and Postgres rejects the whole CREATE/ALTER outright.
    const serialTypes = ['SERIAL', 'BIGSERIAL', 'SMALLSERIAL'];
    sql += col.nullable && !serialTypes.includes(colType) ? ' NULL' : ' NOT NULL';

    if (col.defaultValue !== undefined && col.defaultValue !== '') {
      const rawDefaults = ['CURRENT_TIMESTAMP', 'NOW()', 'NULL', 'TRUE', 'FALSE'];
      const isRaw =
        rawDefaults.some(r => col.defaultValue!.toUpperCase().startsWith(r)) ||
        /^-?\d/.test(col.defaultValue!);
      sql += isRaw ? ` DEFAULT ${col.defaultValue}` : ` DEFAULT '${col.defaultValue}'`;
    }
    if (col.isUnique && !col.isPrimaryKey) {
      sql += ' UNIQUE';
    }
  }
  return sql;
}

export const postgresqlAdapterTableMixin: PostgreSQLAdapterTableMixin = {
  async createTable(
    this: PostgreSQLAdapter,
    database: string,
    definition: TableDefinition,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const lines: string[] = [];

    for (const col of definition.columns) {
      lines.push('  ' + buildColumnSQL.call(this, col));
    }

    const pkCols = definition.columns.filter(c => c.isPrimaryKey);
    if (pkCols.length > 0) {
      lines.push(`  PRIMARY KEY (${pkCols.map(c => q(c.name)).join(', ')})`);
    }

    if (definition.foreignKeys && definition.foreignKeys.length > 0) {
      for (const fk of definition.foreignKeys) {
        if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
          const fkCols = fk.columns.map(c => q(c)).join(', ');
          const refCols = fk.referencedColumns.map(c => q(c)).join(', ');
          const refSchema = fk.referencedSchema || schema;
          let fkLine = `  CONSTRAINT ${q(fk.name)} FOREIGN KEY (${fkCols}) REFERENCES "${refSchema}".${q(fk.referencedTable)} (${refCols})`;
          if (fk.onUpdate) fkLine += ` ON UPDATE ${fk.onUpdate}`;
          if (fk.onDelete) fkLine += ` ON DELETE ${fk.onDelete}`;
          lines.push(fkLine);
        }
      }
    }

    if (definition.checks && definition.checks.length > 0) {
      for (const chk of definition.checks) {
        if (chk.expression.trim()) {
          lines.push(`  CONSTRAINT ${q(chk.name)} CHECK (${chk.expression})`);
        }
      }
    }

    if (definition.exclusions && definition.exclusions.length > 0) {
      for (const excl of definition.exclusions) {
        if (excl.definition.trim()) {
          lines.push(`  CONSTRAINT ${q(excl.name)} EXCLUDE ${excl.definition}`);
        }
      }
    }

    const schemaAndTable = `${q(schema)}.${q(definition.name)}`;
    const partitionClause = definition.partitionBy?.trim()
      ? ` PARTITION BY ${definition.partitionBy.trim()}`
      : '';
    const sql = `CREATE TABLE ${schemaAndTable} (\n${lines.join(',\n')}\n)${partitionClause}`;

    try {
      await this.query(sql, [], database);
    } catch (err) {
      log.error('CREATE TABLE failed', err, { database, schema, table: definition.name });
      throw err;
    }

    for (const idx of definition.indexes.filter(
      i => !i.isPrimary && i.name.trim() && i.columns.length > 0
    )) {
      const keyword = idx.unique ? 'UNIQUE INDEX' : 'INDEX';
      const cols = idx.columns.map(c => q(c)).join(', ');
      const method =
        idx.indexType && idx.indexType !== 'BTREE' ? ` USING ${idx.indexType.toLowerCase()}` : '';
      const createIndexSql = `CREATE ${keyword} ${q(idx.name)} ON ${schemaAndTable} ${method} (${cols})`;
      await this.query(createIndexSql, [], database);
    }

    if (definition.comment) {
      await this.query(
        `COMMENT ON TABLE ${schemaAndTable} IS '${definition.comment.replace(/'/g, "''")}'`,
        [],
        database
      );
    }

    for (const col of definition.columns) {
      if (col.comment) {
        await this.query(
          `COMMENT ON COLUMN ${schemaAndTable}.${q(col.name)} IS '${col.comment.replace(/'/g, "''")}'`,
          [],
          database
        );
      }
    }
  },

  async dropTable(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP TABLE IF EXISTS ${q(schema)}.${q(table)}`, [], database);
  },

  async editTable(
    this: PostgreSQLAdapter,
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema: string = 'public'
  ): Promise<void> {
    await this.beginTransaction(database);
    if (database && this.physicalDatabases.has(database)) {
      this.currentDatabase = database;
    }
    try {
      const q = (n: string) => this.quoteIdentifier(n);
      const dropConstraints: string[] = [];
      const dropColumns: string[] = [];
      const alterColumns: string[] = [];
      const addColumns: string[] = [];
      const addConstraints: string[] = [];

      // Sequential, not Promise.all: once beginTransaction() above sets this.activeTransaction,
      // every this.query() call routes through that same single pg client, which (unlike the
      // pool) can't safely run concurrent queries — relying on pg's deprecated implicit query
      // queue to serialize them is asking for trouble in a future major version.
      const oldColumns = await this.getColumns(database, oldName, schema);
      const oldIndexes = await this.getIndexes(database, oldName, schema);
      const oldFKs = await this.getForeignKeys(database, oldName, schema).catch(() => []);
      const oldChecks = await this.getCheckConstraints(database, oldName, schema).catch(() => []);
      const oldExclusions = await this.getExclusionConstraints(database, oldName, schema).catch(
        () => []
      );

      const oldColMap = new Map(oldColumns.map(c => [c.name, c]));
      const newColByOriginal = new Map(definition.columns.map(c => [c.originalName ?? c.name, c]));

      const schemaAndOldTable = `${q(schema)}.${q(oldName)}`;

      for (const old of oldColumns) {
        if (!newColByOriginal.has(old.name)) {
          dropColumns.push(`DROP COLUMN ${q(old.name)}`);
        }
      }

      for (const col of definition.columns) {
        const origName = col.originalName ?? col.name;
        if (origName !== col.name && oldColMap.has(origName)) {
          const renameSql = `ALTER TABLE ${schemaAndOldTable} RENAME COLUMN ${q(origName)} TO ${q(col.name)}`;
          await this.query(renameSql, [], database);
          oldColMap.set(col.name, { ...oldColMap.get(origName)!, name: col.name });
          oldColMap.delete(origName);
        }
      }

      for (const col of definition.columns) {
        const existingOld = oldColMap.get(col.name);

        if (!existingOld) {
          addColumns.push(`ADD COLUMN ${buildColumnSQL.call(this, col)}`);
        } else if (
          existingOld.isGenerated ||
          col.isGenerated ||
          existingOld.identity ||
          col.identity
        ) {
          // Postgres rejects ALTER COLUMN TYPE / SET DEFAULT / SET NOT NULL on a generated or
          // identity column — reshaping one needs a manual DROP + ADD COLUMN. Leave it untouched
          // so an unrelated edit elsewhere on the table still produces valid DDL. Mirrors the
          // matching guard in postgresSqlBuilder.ts, which is what the SQL Code tab shows: the
          // preview claimed the save would skip these columns while this side still emitted the
          // rejected clauses, so the whole ALTER TABLE failed on a table the preview called fine.
          continue;
        } else {
          const newIsBuiltin = PG_BUILTIN_TYPES.has(col.type.toUpperCase());
          let colType = formatColumnType.call(this, col.type);
          if (newIsBuiltin && col.length) colType += `(${col.length})`;
          if (col.isArray) colType += '[]';

          // existingOld.type is Postgres's own format_type() output — its own catalog spelling
          // ("character varying", "timestamp(3) without time zone"), lowercase, with length/
          // precision embedded in a shape that varies by type family. Parsing + canonicalizing
          // it into the same "CANONICAL_NAME(length)" shape buildColumnSQL/colType already use
          // for the new side is required before comparing — otherwise almost every VARCHAR/CHAR/
          // NUMERIC/TIMESTAMP*/TIME* column looks "changed" on every single edit (old side stays
          // raw/lowercase, new side is uppercased), which silently re-issues a no-op
          // ALTER COLUMN ... TYPE ... on every save and fails outright if a view depends on it.
          const oldParsed = parsePostgresFormatType(existingOld.type);
          const oldCanonicalType = canonicalizePostgresType(oldParsed.baseType);
          const oldIsBuiltin = PG_BUILTIN_TYPES.has(oldCanonicalType);
          let oldType = oldIsBuiltin ? oldCanonicalType : existingOld.type;
          if (oldIsBuiltin && oldParsed.length) oldType += `(${oldParsed.length})`;
          // existingOld.type is the raw, unparsed format_type() string — for a non-builtin type
          // (custom enum/composite/domain) it still carries its own trailing "[]" verbatim, so
          // only the builtin branch (whose oldType came from the array-stripped oldParsed.baseType)
          // needs it appended back.
          if (oldIsBuiltin && oldParsed.isArray) oldType += '[]';

          const normalizeType = (t: string) => {
            const cleaned = t.trim();
            if (cleaned === 'INT') return 'INTEGER';
            if (cleaned === 'BOOL') return 'BOOLEAN';
            return cleaned;
          };

          const newTypeForCompare = newIsBuiltin
            ? colType
            : col.isArray
              ? `${col.type}[]`
              : col.type;
          if (normalizeType(oldType) !== normalizeType(newTypeForCompare)) {
            alterColumns.push(`ALTER COLUMN ${q(col.name)} TYPE ${colType}`);
          }

          if (existingOld.nullable !== col.nullable) {
            if (col.nullable) {
              alterColumns.push(`ALTER COLUMN ${q(col.name)} DROP NOT NULL`);
            } else {
              alterColumns.push(`ALTER COLUMN ${q(col.name)} SET NOT NULL`);
            }
          }

          if (!col.isAutoIncrement) {
            const rawOldDefault = existingOld.defaultValue;
            const oldDefault =
              rawOldDefault !== undefined && rawOldDefault !== null
                ? stripPostgresDefaultCast(rawOldDefault)
                : rawOldDefault;
            const newDefault = col.defaultValue;
            if (oldDefault !== newDefault) {
              if (newDefault === undefined || newDefault === '') {
                alterColumns.push(`ALTER COLUMN ${q(col.name)} DROP DEFAULT`);
              } else {
                const rawDefaults = ['CURRENT_TIMESTAMP', 'NOW()', 'NULL', 'TRUE', 'FALSE'];
                const isRaw =
                  rawDefaults.some(r => newDefault.toUpperCase().startsWith(r)) ||
                  /^-?\d/.test(newDefault);
                const valStr = isRaw ? newDefault : `'${newDefault}'`;
                alterColumns.push(`ALTER COLUMN ${q(col.name)} SET DEFAULT ${valStr}`);
              }
            }
          }
        }
      }

      const oldPKs = oldColumns.filter(c => c.isPrimaryKey).map(c => c.name);
      const newPKs = definition.columns.filter(c => c.isPrimaryKey).map(c => c.name);
      const pkChanged = JSON.stringify(oldPKs.sort()) !== JSON.stringify(newPKs.sort());
      if (pkChanged) {
        if (oldPKs.length > 0) {
          const pkConstraintSql = `
          SELECT conname FROM pg_constraint
          WHERE conrelid = regclass($1)::oid AND contype = 'p'
        `;
          const pkRes = await this.query<{ conname: string }>(
            pkConstraintSql,
            [`${q(schema)}.${q(oldName)}`],
            database
          );
          if (pkRes.rows[0]) {
            dropConstraints.push(`DROP CONSTRAINT ${q(pkRes.rows[0].conname)}`);
          }
        }
        if (newPKs.length > 0) {
          addConstraints.push(`ADD PRIMARY KEY (${newPKs.map(n => q(n)).join(', ')})`);
        }
      }

      // Group old foreign keys by constraint name
      const groupedOldFks: ForeignKeyDefinition[] = [];
      const fkMap = new Map<string, ForeignKeyDefinition>();
      for (const fk of oldFKs || []) {
        if (!fkMap.has(fk.name)) {
          const item: ForeignKeyDefinition = {
            name: fk.name,
            columns: [fk.column],
            referencedTable: fk.referencedTable,
            referencedColumns: [fk.referencedColumn],
            onUpdate: (fk.onUpdate || 'CASCADE') as ForeignKeyDefinition['onUpdate'],
            onDelete: (fk.onDelete || 'CASCADE') as ForeignKeyDefinition['onDelete']
          };
          fkMap.set(fk.name, item);
          groupedOldFks.push(item);
        } else {
          const existing = fkMap.get(fk.name)!;
          existing.columns.push(fk.column);
          existing.referencedColumns.push(fk.referencedColumn);
        }
      }

      // Foreign Key changes
      const oldFKMap = new Map<string, ForeignKeyDefinition>();
      for (const fk of groupedOldFks) {
        oldFKMap.set(fk.name, fk);
      }
      const newFKMap = new Map(
        (definition.foreignKeys ?? [])
          .filter(
            fk => fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0
          )
          .map(fk => [fk.name, fk])
      );

      for (const [name, oldFk] of oldFKMap) {
        const newFk = newFKMap.get(name);
        const hasFkDiff =
          !newFk ||
          JSON.stringify(oldFk.columns) !== JSON.stringify(newFk.columns) ||
          oldFk.referencedTable !== newFk.referencedTable ||
          (oldFk.referencedSchema || schema) !== (newFk.referencedSchema || schema) ||
          JSON.stringify(oldFk.referencedColumns) !== JSON.stringify(newFk.referencedColumns) ||
          oldFk.onUpdate !== newFk.onUpdate ||
          oldFk.onDelete !== newFk.onDelete;

        if (hasFkDiff) {
          dropConstraints.push(`DROP CONSTRAINT ${q(name)}`);
        }
      }
      for (const [name, newFk] of newFKMap) {
        const oldFk = oldFKMap.get(name);
        const hasFkDiff =
          !oldFk ||
          JSON.stringify(oldFk.columns) !== JSON.stringify(newFk.columns) ||
          oldFk.referencedTable !== newFk.referencedTable ||
          (oldFk.referencedSchema || schema) !== (newFk.referencedSchema || schema) ||
          JSON.stringify(oldFk.referencedColumns) !== JSON.stringify(newFk.referencedColumns) ||
          oldFk.onUpdate !== newFk.onUpdate ||
          oldFk.onDelete !== newFk.onDelete;

        if (hasFkDiff) {
          const fkCols = newFk.columns.map(c => q(c)).join(', ');
          const refCols = newFk.referencedColumns.map(c => q(c)).join(', ');
          const refSchema = newFk.referencedSchema || schema;
          let fkClause = `ADD CONSTRAINT ${q(name)} FOREIGN KEY (${fkCols}) REFERENCES "${refSchema}".${q(newFk.referencedTable)} (${refCols})`;
          if (newFk.onUpdate) fkClause += ` ON UPDATE ${newFk.onUpdate}`;
          if (newFk.onDelete) fkClause += ` ON DELETE ${newFk.onDelete}`;
          addConstraints.push(fkClause);
        }
      }

      // Check Constraint changes
      const oldChkMap = new Map((oldChecks ?? []).map(c => [c.name, c]));
      const newChkMap = new Map(
        (definition.checks ?? []).filter(c => c.expression.trim()).map(c => [c.name, c])
      );

      for (const [name, oldChk] of oldChkMap) {
        const newChk = newChkMap.get(name);
        const hasChkDiff = !newChk || oldChk.expression !== newChk.expression;

        if (hasChkDiff) {
          dropConstraints.push(`DROP CONSTRAINT ${q(name)}`);
        }
      }
      for (const [name, newChk] of newChkMap) {
        const oldChk = oldChkMap.get(name);
        const hasChkDiff = !oldChk || oldChk.expression !== newChk.expression;

        if (hasChkDiff) {
          addConstraints.push(`ADD CONSTRAINT ${q(name)} CHECK (${newChk.expression})`);
        }
      }

      // Exclusion Constraint changes
      const oldExclMap = new Map((oldExclusions ?? []).map(e => [e.name, e]));
      const newExclMap = new Map(
        (definition.exclusions ?? []).filter(e => e.definition.trim()).map(e => [e.name, e])
      );

      for (const [name, oldExcl] of oldExclMap) {
        const newExcl = newExclMap.get(name);
        const hasExclDiff = !newExcl || oldExcl.definition !== newExcl.definition;

        if (hasExclDiff) {
          dropConstraints.push(`DROP CONSTRAINT ${q(name)}`);
        }
      }
      for (const [name, newExcl] of newExclMap) {
        const oldExcl = oldExclMap.get(name);
        const hasExclDiff = !oldExcl || oldExcl.definition !== newExcl.definition;

        if (hasExclDiff) {
          addConstraints.push(`ADD CONSTRAINT ${q(name)} EXCLUDE ${newExcl.definition}`);
        }
      }

      const clauses = [
        ...dropConstraints,
        ...dropColumns,
        ...alterColumns,
        ...addColumns,
        ...addConstraints
      ];

      if (clauses.length > 0) {
        const sql = `ALTER TABLE ${schemaAndOldTable} ${clauses.join(', ')}`;
        await this.query(sql, [], database);
      }

      const oldIdxMap = new Map(
        oldIndexes
          .filter(i => i.name !== 'PRIMARY' && !i.name.endsWith('_pkey'))
          .map(i => [i.name, i])
      );
      const newIdxMap = new Map(
        definition.indexes
          .filter(i => !i.isPrimary && i.name.trim() && i.columns.length > 0)
          .map(i => [i.name, i])
      );

      for (const [name] of oldIdxMap) {
        if (!newIdxMap.has(name)) {
          await this.query(`DROP INDEX IF EXISTS ${q(schema)}.${q(name)}`, [], database);
        }
      }

      for (const [name, idx] of newIdxMap) {
        const oldIdx = oldIdxMap.get(name);
        const hasIdxDiff =
          !oldIdx ||
          oldIdx.unique !== idx.unique ||
          JSON.stringify(oldIdx.columns) !== JSON.stringify(idx.columns);

        if (hasIdxDiff) {
          if (oldIdx) {
            await this.query(`DROP INDEX IF EXISTS ${q(schema)}.${q(name)}`, [], database);
          }
          const keyword = idx.unique ? 'UNIQUE INDEX' : 'INDEX';
          const cols = idx.columns.map(c => q(c)).join(', ');
          const method =
            idx.indexType && idx.indexType !== 'BTREE'
              ? ` USING ${idx.indexType.toLowerCase()}`
              : '';
          const createIndexSql = `CREATE ${keyword} ${q(name)} ON ${q(schema)}.${q(oldName)} ${method} (${cols})`;
          await this.query(createIndexSql, [], database);
        }
      }

      if (oldName !== definition.name) {
        const renameTableSql = `ALTER TABLE ${schemaAndOldTable} RENAME TO ${q(definition.name)}`;
        await this.query(renameTableSql, [], database);
      }

      const currentTable = oldName !== definition.name ? definition.name : oldName;
      const schemaAndNewTable = `${q(schema)}.${q(currentTable)}`;

      if (definition.comment !== undefined) {
        await this.query(
          `COMMENT ON TABLE ${schemaAndNewTable} IS ${definition.comment ? `'${definition.comment.replace(/'/g, "''")}'` : 'NULL'}`,
          [],
          database
        );
      }

      for (const col of definition.columns) {
        if (col.comment !== undefined) {
          await this.query(
            `COMMENT ON COLUMN ${schemaAndNewTable}.${q(col.name)} IS ${col.comment ? `'${col.comment.replace(/'/g, "''")}'` : 'NULL'}`,
            [],
            database
          );
        }
      }
      await this.commit();
    } catch (err) {
      await this.rollback();
      throw err;
    }
  },

  async getPartitionInfo(
    this: PostgreSQLAdapter,
    database: string,
    table: string,
    schema: string = 'public'
  ): Promise<PartitionedTableInfo> {
    const strategySql = `
      SELECT pg_catalog.pg_get_partkeydef(c.oid) AS strategy_def
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_partitioned_table pt ON pt.partrelid = c.oid
      WHERE n.nspname = $1 AND c.relname = $2
    `;
    const strategyResult = await this.query<{ strategy_def: string }>(
      strategySql,
      [schema, table],
      database
    );
    if (strategyResult.rows.length === 0) {
      return { isPartitioned: false, partitions: [] };
    }

    const partitionsSql = `
      SELECT
        child.relname AS name,
        pg_catalog.pg_get_expr(child.relpartbound, child.oid) AS bound
      FROM pg_catalog.pg_inherits inh
      JOIN pg_catalog.pg_class child ON child.oid = inh.inhrelid
      JOIN pg_catalog.pg_class parent ON parent.oid = inh.inhparent
      JOIN pg_catalog.pg_namespace n ON n.oid = parent.relnamespace
      WHERE n.nspname = $1 AND parent.relname = $2
      ORDER BY child.relname
    `;
    const partitionsResult = await this.query<{ name: string; bound: string }>(
      partitionsSql,
      [schema, table],
      database
    );

    return {
      isPartitioned: true,
      strategyDef: strategyResult.rows[0].strategy_def,
      partitions: partitionsResult.rows.map(r => ({ name: r.name, bound: r.bound }))
    };
  },

  async createTablePartition(
    this: PostgreSQLAdapter,
    database: string,
    parentTable: string,
    partitionName: string,
    forValuesClause: string,
    schema: string = 'public'
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const sql = `CREATE TABLE ${q(schema)}.${q(partitionName)} PARTITION OF ${q(schema)}.${q(parentTable)} FOR VALUES ${forValuesClause}`;
    await this.query(sql, [], database);
  },

  async dropTablePartition(
    this: PostgreSQLAdapter,
    database: string,
    _parentTable: string,
    partitionName: string,
    schema: string = 'public'
  ): Promise<void> {
    // A PostgreSQL partition is itself a table; dropping that table removes the partition.
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(`DROP TABLE ${q(schema)}.${q(partitionName)}`, [], database);
  }
};
