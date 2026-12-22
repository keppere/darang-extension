// ──────────────────────────────────────────────
// MySQLAdapter — Table management: createTable, dropTable, editTable.
// ──────────────────────────────────────────────

import type {
  TableDefinition,
  ColumnDefinition,
  ForeignKeyInfo,
  ForeignKeyDefinition,
  PartitionedTableInfo
} from '@shared/types/query.types';
import type { MySQLAdapter } from './MySQLAdapter';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';

const log = rootLog.child('mysql');

export interface MySQLAdapterTableMixin {
  createTable(database: string, definition: TableDefinition): Promise<void>;
  dropTable(database: string, table: string): Promise<void>;
  editTable(database: string, oldName: string, definition: TableDefinition): Promise<void>;
  getPartitionInfo(database: string, table: string): Promise<PartitionedTableInfo>;
  createTablePartition(
    database: string,
    parentTable: string,
    partitionName: string,
    forValuesClause: string
  ): Promise<void>;
  dropTablePartition(database: string, parentTable: string, partitionName: string): Promise<void>;
}

/**
 * Render an index's column list, applying each column's MySQL prefix length when set:
 * `` `display_name`(16), `email` ``. `prefixLengths` is aligned index-for-index with
 * `columns`; a null / missing entry means the whole column.
 */
function indexColumnList(
  columns: string[],
  prefixLengths: (number | null)[] | undefined,
  q: (n: string) => string
): string {
  return columns
    .map((c, i) => {
      const len = prefixLengths?.[i];
      return len != null && Number.isFinite(len) ? `${q(c)}(${len})` : q(c);
    })
    .join(', ');
}

/** Normalise `prefixLengths` to a plain array aligned with `columns` for diffing. */
function normPrefixLengths(idx: {
  columns: string[];
  prefixLengths?: (number | null)[];
}): (number | null)[] {
  return idx.columns.map((_, i) => idx.prefixLengths?.[i] ?? null);
}

const SPATIAL_TYPES = new Set([
  'GEOMETRY',
  'POINT',
  'LINESTRING',
  'POLYGON',
  'MULTIPOINT',
  'MULTILINESTRING',
  'MULTIPOLYGON',
  'GEOMETRYCOLLECTION'
]);
const isSpatialType = (type: string) => SPATIAL_TYPES.has(type.toUpperCase());

function groupForeignKeys(fks: ForeignKeyInfo[]): ForeignKeyDefinition[] {
  const map = new Map<string, ForeignKeyDefinition>();
  for (const fk of fks) {
    if (!map.has(fk.name)) {
      map.set(fk.name, {
        name: fk.name,
        columns: [fk.column],
        referencedTable: fk.referencedTable,
        referencedColumns: [fk.referencedColumn],
        onUpdate: fk.onUpdate as ForeignKeyDefinition['onUpdate'],
        onDelete: fk.onDelete as ForeignKeyDefinition['onDelete']
      });
    } else {
      const existing = map.get(fk.name)!;
      existing.columns.push(fk.column);
      existing.referencedColumns.push(fk.referencedColumn);
    }
  }
  return Array.from(map.values());
}

/** Build the column SQL fragment for CREATE / ALTER TABLE */
function buildColumnSQL(this: MySQLAdapter, col: ColumnDefinition): string {
  const q = (n: string) => this.quoteIdentifier(n);
  let colType = col.type.toUpperCase();
  if (col.length) colType += `(${col.length})`;
  if (col.unsigned) colType += ' UNSIGNED';

  let sql = `${q(col.name)} ${colType}`;
  if (!this.isMariaDB && isSpatialType(col.type) && col.srid != null && Number.isFinite(col.srid)) {
    sql += ` SRID ${col.srid}`;
  }
  if (col.collation) {
    sql += ` COLLATE ${col.collation}`;
  }

  if (col.isGenerated && col.generationExpression) {
    sql += ` GENERATED ALWAYS AS (${col.generationExpression}) ${col.generationType || 'VIRTUAL'}`;
  } else {
    sql += col.nullable ? ' NULL' : ' NOT NULL';

    if (col.defaultValue !== undefined && col.defaultValue !== null && col.defaultValue !== '') {
      const rawDefaults = ['CURRENT_TIMESTAMP', 'NOW()', 'NULL', '0', '1', 'TRUE', 'FALSE'];
      const isRaw =
        rawDefaults.some(r => col.defaultValue!.toUpperCase().startsWith(r)) ||
        /^-?\d/.test(col.defaultValue!) ||
        (col.defaultValue!.startsWith('(') && col.defaultValue!.endsWith(')'));
      sql += isRaw ? ` DEFAULT ${col.defaultValue}` : ` DEFAULT '${col.defaultValue}'`;
    }
    if (col.isAutoIncrement) sql += ' AUTO_INCREMENT';
    if (col.onUpdate) sql += ` ON UPDATE ${col.onUpdate}`;
  }

  if (col.comment) {
    sql += ` COMMENT '${col.comment.replace(/'/g, "''")}'`;
  }
  return sql;
}

/**
 * Splits a CREATE TABLE column-list body into its top-level, comma-separated clauses
 * (column definitions, keys, constraints), respecting nested parens and quoted strings
 * (e.g. `DECIMAL(10,2)`, `ENUM('a,b','c')`) so an embedded comma doesn't split a clause.
 */
function splitTopLevelClauses(body: string): string[] {
  const clauses: string[] = [];
  let current = '';
  let depth = 0;
  let inQuotes = false;
  let quoteChar = '';

  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (inQuotes) {
      current += char;
      if (char === quoteChar) {
        if (body[i + 1] === quoteChar) {
          current += body[++i];
        } else {
          inQuotes = false;
        }
      }
      continue;
    }
    if (char === "'" || char === '`' || char === '"') {
      inQuotes = true;
      quoteChar = char;
      current += char;
      continue;
    }
    if (char === '(') {
      depth++;
      current += char;
      continue;
    }
    if (char === ')') {
      depth--;
      current += char;
      continue;
    }
    if (char === ',' && depth === 0) {
      clauses.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) clauses.push(current.trim());
  return clauses;
}

/**
 * Extracts each column's exact, authoritative definition clause (name + type + every
 * attribute — ON UPDATE, generation expression, collation, comment, etc. — verbatim) from a
 * `SHOW CREATE TABLE` statement, keyed by column name. Column definition clauses are the only
 * ones that start with a backtick-quoted identifier (keys/constraints start with a keyword),
 * which is how column clauses are distinguished from the rest.
 */
function extractColumnFragments(createTableSql: string): Map<string, string> {
  const map = new Map<string, string>();
  const openParenIdx = createTableSql.indexOf('(');
  const closeParenIdx = createTableSql.lastIndexOf(')');
  if (openParenIdx === -1 || closeParenIdx === -1) return map;

  const body = createTableSql.slice(openParenIdx + 1, closeParenIdx);
  for (const clause of splitTopLevelClauses(body)) {
    const match = clause.match(/^`((?:[^`]|``)+)`/);
    if (match) {
      const colName = match[1].replace(/``/g, '`');
      map.set(colName, clause);
    }
  }
  return map;
}

export const mysqlAdapterTableMixin: MySQLAdapterTableMixin = {
  async createTable(
    this: MySQLAdapter,
    database: string,
    definition: TableDefinition
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const lines: string[] = [];

    // Column definitions
    for (const col of definition.columns) {
      lines.push('  ' + buildColumnSQL.call(this, col));
    }

    // PRIMARY KEY
    const pkCols = definition.columns.filter(c => c.isPrimaryKey);
    if (pkCols.length > 0) {
      lines.push(`  PRIMARY KEY (${pkCols.map(c => q(c.name)).join(', ')})`);
    }

    // UNIQUE keys from column-level isUnique (excluding PK columns)
    for (const col of definition.columns.filter(c => c.isUnique && !c.isPrimaryKey)) {
      lines.push(`  UNIQUE KEY ${q('uq_' + col.name)} (${q(col.name)})`);
    }

    // Additional indexes (skip any with empty name or no columns)
    for (const idx of definition.indexes.filter(
      i => !i.isPrimary && i.name.trim() && i.columns.length > 0
    )) {
      const keyword = idx.unique ? 'UNIQUE KEY' : 'KEY';
      const cols = indexColumnList(idx.columns, idx.prefixLengths, q);
      const using = idx.indexType && idx.indexType !== 'BTREE' ? ` USING ${idx.indexType}` : '';
      lines.push(`  ${keyword} ${q(idx.name)} (${cols})${using}`);
    }

    // Foreign Keys
    if (definition.foreignKeys && definition.foreignKeys.length > 0) {
      for (const fk of definition.foreignKeys) {
        if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
          const fkCols = fk.columns.map(c => q(c)).join(', ');
          const refCols = fk.referencedColumns.map(c => q(c)).join(', ');
          let fkLine = `  CONSTRAINT ${q(fk.name)} FOREIGN KEY (${fkCols}) REFERENCES ${q(fk.referencedTable)} (${refCols})`;
          if (fk.onUpdate) fkLine += ` ON UPDATE ${fk.onUpdate}`;
          if (fk.onDelete) fkLine += ` ON DELETE ${fk.onDelete}`;
          lines.push(fkLine);
        }
      }
    }

    // Check Constraints
    if (definition.checks && definition.checks.length > 0) {
      for (const chk of definition.checks) {
        if (chk.expression.trim()) {
          const enforced = !this.isMariaDB && chk.enforced === false ? ' NOT ENFORCED' : '';
          lines.push(`  CONSTRAINT ${q(chk.name)} CHECK (${chk.expression})${enforced}`);
        }
      }
    }

    let sql =
      'CREATE TABLE ' + q(database) + '.' + q(definition.name) + ' (\n' + lines.join(',\n') + '\n)';

    const opts: string[] = [];
    if (definition.engine) opts.push(`ENGINE=${definition.engine}`);
    if (definition.charset) opts.push(`DEFAULT CHARSET=${definition.charset}`);
    if (definition.collation) opts.push(`COLLATE=${definition.collation}`);
    if (definition.comment) opts.push(`COMMENT='${definition.comment.replace(/'/g, "''")}'`);
    if (definition.autoIncrementStart) opts.push(`AUTO_INCREMENT=${definition.autoIncrementStart}`);
    if (definition.rowFormat) opts.push(`ROW_FORMAT=${definition.rowFormat}`);
    if (opts.length > 0) sql += ' ' + opts.join(' ');

    await this.query(sql);
    await bestEffort(
      this.query(`ANALYZE TABLE ${q(database)}.${q(definition.name)}`),
      'refresh table statistics',
      log
    );
  },

  async dropTable(this: MySQLAdapter, database: string, table: string): Promise<void> {
    await this.query(`DROP TABLE ${this.quoteIdentifier(database)}.${this.quoteIdentifier(table)}`);
  },

  async editTable(
    this: MySQLAdapter,
    database: string,
    oldName: string,
    definition: TableDefinition
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    const clauses: string[] = [];

    // Fetch current state
    const [oldColumns, oldIndexes, oldFKs, oldChecks, allTables, showCreateResult] =
      await Promise.all([
        this.getColumns(database, oldName),
        this.getIndexes(database, oldName),
        this.getForeignKeys(database, oldName).catch(() => []),
        this.getCheckConstraints(database, oldName).catch(() => []),
        this.getTables(database),
        this.query<{ 'Create Table': string }>(`SHOW CREATE TABLE ${q(database)}.${q(oldName)}`)
      ]);
    const oldTableInfo = allTables.find(t => t.name === oldName);
    if (oldTableInfo?.type === 'sequence') {
      throw new Error(`Cannot edit sequence "${oldName}" as a table.`);
    }
    // Each column's exact, authoritative definition text (type, ON UPDATE, generation
    // expression, collation, comment — everything verbatim), used below to reissue a column
    // unchanged when only its position moved, instead of rebuilding it from the frontend's
    // parsed ColumnDefinition, which isn't guaranteed to round-trip every attribute losslessly.
    const columnFragments = extractColumnFragments(
      showCreateResult.rows[0]?.['Create Table'] ?? ''
    );

    const oldColMap = new Map(oldColumns.map(c => [c.name, c]));
    const newColByOriginal = new Map(definition.columns.map(c => [c.originalName ?? c.name, c]));
    const oldColNames = oldColumns.map(c => c.name);

    // DROP columns that no longer exist
    for (const old of oldColumns) {
      if (!newColByOriginal.has(old.name)) {
        clauses.push(`DROP COLUMN ${q(old.name)}`);
      }
    }

    // ADD or CHANGE/MODIFY columns
    for (let colIdx = 0; colIdx < definition.columns.length; colIdx++) {
      const col = definition.columns[colIdx];
      const origName = col.originalName ?? col.name;
      const existingOld = oldColMap.get(origName);

      // Compute position clause
      const origIndex = oldColNames.indexOf(origName);
      const expectedPrevOrigName =
        colIdx > 0
          ? (definition.columns[colIdx - 1].originalName ?? definition.columns[colIdx - 1].name)
          : null;
      const actualPrevOrigName = origIndex > 0 ? oldColNames[origIndex - 1] : null;

      let positionClause = '';
      if (expectedPrevOrigName !== actualPrevOrigName) {
        positionClause =
          colIdx === 0 ? ' FIRST' : ` AFTER ${q(definition.columns[colIdx - 1].name)}`;
      }

      if (!existingOld) {
        // Brand new column
        clauses.push(`ADD COLUMN ${buildColumnSQL.call(this, col)}${positionClause}`);
      } else if (origName !== col.name) {
        // Renamed + possibly modified — use CHANGE COLUMN to preserve data
        clauses.push(
          `CHANGE COLUMN ${q(origName)} ${buildColumnSQL.call(this, col)}${positionClause}`
        );
      } else {
        // Possibly modified in-place or reordered
        const isModified =
          existingOld.type.toUpperCase() !== col.type.toUpperCase() ||
          existingOld.nullable !== col.nullable ||
          existingOld.defaultValue !== col.defaultValue ||
          existingOld.comment !== col.comment ||
          existingOld.isAutoIncrement !== col.isAutoIncrement ||
          existingOld.unsigned !== col.unsigned ||
          existingOld.isGenerated !== col.isGenerated ||
          existingOld.generationExpression !== col.generationExpression ||
          existingOld.generationType !== col.generationType ||
          existingOld.collation !== col.collation ||
          (existingOld.srid ?? null) !== (col.srid ?? null);

        if (isModified) {
          clauses.push(`MODIFY COLUMN ${buildColumnSQL.call(this, col)}${positionClause}`);
        } else if (positionClause) {
          // Pure reorder: reissue the column's own current definition verbatim (from
          // SHOW CREATE TABLE) rather than rebuilding it from the frontend object.
          const fragment = columnFragments.get(origName);
          clauses.push(
            `MODIFY COLUMN ${fragment ?? buildColumnSQL.call(this, col)}${positionClause}`
          );
        }
      }
    }

    // PRIMARY KEY changes
    const oldPKs = oldColumns.filter(c => c.isPrimaryKey).map(c => c.name);
    const newPKs = definition.columns.filter(c => c.isPrimaryKey).map(c => c.name);
    const pkChanged = JSON.stringify(oldPKs.sort()) !== JSON.stringify(newPKs.sort());
    if (pkChanged) {
      if (oldPKs.length > 0) clauses.push('DROP PRIMARY KEY');
      if (newPKs.length > 0) clauses.push(`ADD PRIMARY KEY (${newPKs.map(n => q(n)).join(', ')})`);
    }

    // Index diff (skip PRIMARY index)
    const oldIdxMap = new Map(oldIndexes.filter(i => i.name !== 'PRIMARY').map(i => [i.name, i]));
    // Skip indexes with empty names or no columns to avoid MySQL "Invalid use of Null value"
    const newIdxMap = new Map(
      definition.indexes
        .filter(i => !i.isPrimary && i.name.trim() && i.columns.length > 0)
        .map(i => [i.name, i])
    );

    for (const [name] of oldIdxMap) {
      if (!newIdxMap.has(name)) clauses.push(`DROP INDEX ${q(name)}`);
    }
    for (const [name, idx] of newIdxMap) {
      const oldIdx = oldIdxMap.get(name);
      const hasIdxDiff =
        !oldIdx ||
        oldIdx.unique !== idx.unique ||
        oldIdx.type !== idx.indexType ||
        JSON.stringify(oldIdx.columns) !== JSON.stringify(idx.columns) ||
        JSON.stringify(normPrefixLengths(oldIdx)) !== JSON.stringify(normPrefixLengths(idx));

      if (hasIdxDiff) {
        if (oldIdx) clauses.push(`DROP INDEX ${q(name)}`);
        const keyword = idx.unique ? 'UNIQUE INDEX' : 'INDEX';
        const cols = indexColumnList(idx.columns, idx.prefixLengths, q);
        const using = idx.indexType && idx.indexType !== 'BTREE' ? ` USING ${idx.indexType}` : '';
        clauses.push(`ADD ${keyword} ${q(name)} (${cols})${using}`);
      }
    }

    // Foreign Keys diffing
    const oldFKMap = new Map<string, ForeignKeyDefinition>();
    for (const fk of groupForeignKeys(oldFKs)) {
      oldFKMap.set(fk.name, fk);
    }
    const newFKMap = new Map(
      (definition.foreignKeys ?? [])
        .filter(
          fk => fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0
        )
        .map(fk => [fk.name, fk])
    );

    // DROP removed or changed foreign keys
    for (const [name, oldFk] of oldFKMap) {
      const newFk = newFKMap.get(name);
      const hasFkDiff =
        !newFk ||
        JSON.stringify(oldFk.columns) !== JSON.stringify(newFk.columns) ||
        oldFk.referencedTable !== newFk.referencedTable ||
        JSON.stringify(oldFk.referencedColumns) !== JSON.stringify(newFk.referencedColumns) ||
        oldFk.onUpdate !== newFk.onUpdate ||
        oldFk.onDelete !== newFk.onDelete;

      if (hasFkDiff) {
        clauses.push(`DROP FOREIGN KEY ${q(name)}`);
      }
    }

    // ADD brand new or changed foreign keys
    for (const [name, newFk] of newFKMap) {
      const oldFk = oldFKMap.get(name);
      const hasFkDiff =
        !oldFk ||
        JSON.stringify(oldFk.columns) !== JSON.stringify(newFk.columns) ||
        oldFk.referencedTable !== newFk.referencedTable ||
        JSON.stringify(oldFk.referencedColumns) !== JSON.stringify(newFk.referencedColumns) ||
        oldFk.onUpdate !== newFk.onUpdate ||
        oldFk.onDelete !== newFk.onDelete;

      if (hasFkDiff) {
        const fkCols = newFk.columns.map(c => q(c)).join(', ');
        const refCols = newFk.referencedColumns.map(c => q(c)).join(', ');
        let fkClause = `ADD CONSTRAINT ${q(name)} FOREIGN KEY (${fkCols}) REFERENCES ${q(newFk.referencedTable)} (${refCols})`;
        if (newFk.onUpdate) fkClause += ` ON UPDATE ${newFk.onUpdate}`;
        if (newFk.onDelete) fkClause += ` ON DELETE ${newFk.onDelete}`;
        clauses.push(fkClause);
      }
    }

    // Check Constraints diffing
    const oldChkMap = new Map(oldChecks.map(c => [c.name, c]));
    const newChkMap = new Map(
      (definition.checks ?? []).filter(c => c.expression.trim()).map(c => [c.name, c])
    );

    // DROP removed or changed checks
    for (const [name, oldChk] of oldChkMap) {
      const newChk = newChkMap.get(name);
      const hasChkDiff =
        !newChk || oldChk.expression !== newChk.expression || oldChk.enforced !== newChk.enforced;

      if (hasChkDiff) {
        clauses.push(`DROP CONSTRAINT ${q(name)}`);
      }
    }

    // ADD brand new or changed checks
    for (const [name, newChk] of newChkMap) {
      const oldChk = oldChkMap.get(name);
      const hasChkDiff =
        !oldChk || oldChk.expression !== newChk.expression || oldChk.enforced !== newChk.enforced;

      if (hasChkDiff) {
        const enforced = !this.isMariaDB && newChk.enforced === false ? ' NOT ENFORCED' : '';
        clauses.push(`ADD CONSTRAINT ${q(name)} CHECK (${newChk.expression})${enforced}`);
      }
    }

    // Table options changes
    const opts: string[] = [];
    if (definition.engine && definition.engine !== oldTableInfo?.engine) {
      opts.push(`ENGINE=${definition.engine}`);
    }
    if (definition.charset && definition.charset !== oldTableInfo?.charset) {
      opts.push(`DEFAULT CHARSET=${definition.charset}`);
    }
    if (definition.collation && definition.collation !== oldTableInfo?.collation) {
      opts.push(`COLLATE=${definition.collation}`);
    }
    if (definition.comment !== undefined && definition.comment !== (oldTableInfo?.comment || '')) {
      opts.push(`COMMENT='${definition.comment.replace(/'/g, "''")}'`);
    }
    const oldAutoIncrement = oldTableInfo?.autoIncrementStart;
    const newAutoIncrement = definition.autoIncrementStart;
    if (newAutoIncrement && newAutoIncrement !== oldAutoIncrement) {
      opts.push(`AUTO_INCREMENT=${newAutoIncrement}`);
    }
    const oldRowFormat = oldTableInfo?.rowFormat;
    const newRowFormat = definition.rowFormat || 'DEFAULT';
    if (newRowFormat !== (oldRowFormat || 'DEFAULT')) {
      opts.push(`ROW_FORMAT=${newRowFormat}`);
    }

    // Rename last
    if (oldName !== definition.name) {
      clauses.push(`RENAME TO ${q(database)}.${q(definition.name)}`);
    }

    // Split DROP clauses and other clauses to prevent MySQL "Duplicate constraint name" errors when modifying constraints/indexes with the same name
    const dropClauses = clauses.filter(c => c.startsWith('DROP'));
    const otherClauses = clauses.filter(c => !c.startsWith('DROP'));

    if (dropClauses.length > 0 || otherClauses.length > 0 || opts.length > 0) {
      if (dropClauses.length > 0) {
        const sqlDrop =
          'ALTER TABLE ' + q(database) + '.' + q(oldName) + '\n  ' + dropClauses.join(',\n  ');
        await this.query(sqlDrop);
      }

      if (otherClauses.length > 0 || opts.length > 0) {
        const allClauses = [...otherClauses, ...opts].join(',\n  ');
        const sqlOther = 'ALTER TABLE ' + q(database) + '.' + q(oldName) + '\n  ' + allClauses;
        await this.query(sqlOther);
      }

      await bestEffort(
        this.query(`ANALYZE TABLE ${q(database)}.${q(definition.name)}`),
        'refresh table statistics',
        log
      );
    }
  },

  async getPartitionInfo(
    this: MySQLAdapter,
    database: string,
    table: string
  ): Promise<PartitionedTableInfo> {
    const result = await this.query<{
      partitionName: string | null;
      method: string | null;
      expression: string | null;
      description: string | null;
    }>(
      `SELECT
         PARTITION_NAME as partitionName,
         PARTITION_METHOD as method,
         PARTITION_EXPRESSION as expression,
         PARTITION_DESCRIPTION as description
       FROM information_schema.PARTITIONS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         AND PARTITION_NAME IS NOT NULL
         AND SUBPARTITION_NAME IS NULL
       ORDER BY PARTITION_ORDINAL_POSITION`,
      [database, table]
    );

    if (result.rows.length === 0) {
      return { isPartitioned: false, partitions: [] };
    }

    const method = (result.rows[0].method ?? '').toUpperCase();
    const expression = result.rows[0].expression?.trim();
    const strategyDef = expression ? `${method} (${expression})` : method;
    // MySQL RANGE/LIST partitions are named and individually add/droppable; HASH/KEY are
    // managed only as a count (ADD PARTITION PARTITIONS n / COALESCE PARTITION n).
    const canAddPartition = method.includes('RANGE') || method.includes('LIST');

    const partitions = result.rows.map(r => {
      let bound = '—';
      if (r.description && r.description !== 'NULL') {
        if (method.includes('RANGE')) bound = `VALUES LESS THAN (${r.description})`;
        else if (method.includes('LIST')) bound = `VALUES IN (${r.description})`;
        else bound = r.description;
      }
      return { name: r.partitionName as string, bound };
    });

    return { isPartitioned: true, strategyDef, partitions, canAddPartition };
  },

  async createTablePartition(
    this: MySQLAdapter,
    database: string,
    parentTable: string,
    partitionName: string,
    forValuesClause: string
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    // `forValuesClause` is the user-entered bound, e.g. "LESS THAN (2025)" or "IN (1,2,3)".
    await this.query(
      `ALTER TABLE ${q(database)}.${q(parentTable)} ADD PARTITION (PARTITION ${q(partitionName)} VALUES ${forValuesClause})`
    );
  },

  async dropTablePartition(
    this: MySQLAdapter,
    database: string,
    parentTable: string,
    partitionName: string
  ): Promise<void> {
    const q = (n: string) => this.quoteIdentifier(n);
    await this.query(
      `ALTER TABLE ${q(database)}.${q(parentTable)} DROP PARTITION ${q(partitionName)}`
    );
  }
};
