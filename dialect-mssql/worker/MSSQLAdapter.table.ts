// ──────────────────────────────────────────────
// MSSQLAdapter.table.ts — Table DDL: createTable, dropTable, editTable.
// ──────────────────────────────────────────────

import type {
  TableDefinition,
  ColumnDefinition,
  ColumnInfo,
  ForeignKeyInfo,
  ForeignKeyDefinition,
  IndexDefinition,
  IndexInfo
} from '@shared/types/query.types';
import type { MSSQLAdapter } from './MSSQLAdapter';
import { resolveSchema, resolvePhysicalDatabase } from './MSSQLAdapter.schema';
import { bracketed, escapeStringLiteral, matchesColumn } from '@ext/dialect-mssql/shared/mssqlDdl';

export interface MSSQLAdapterTableMixin {
  createTable(database: string, definition: TableDefinition, schema?: string): Promise<void>;
  dropTable(database: string, table: string, schema?: string): Promise<void>;
  editTable(
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema?: string
  ): Promise<void>;
}

const WITH_LENGTH_TYPES = new Set([
  'CHAR',
  'VARCHAR',
  'NCHAR',
  'NVARCHAR',
  'BINARY',
  'VARBINARY',
  'DECIMAL',
  'NUMERIC',
  'DATETIME2',
  'DATETIMEOFFSET',
  'TIME',
  'FLOAT'
]);

function supportsLength(type: string): boolean {
  return WITH_LENGTH_TYPES.has(type.toUpperCase());
}

function formatColumnType(col: ColumnDefinition | ColumnInfo): string {
  const cleanType = col.type.trim().toUpperCase();
  const match = cleanType.match(/^(.*?)\(([^)]+)\)$/);
  const baseType = match ? match[1].trim() : cleanType;
  const len = ('length' in col ? col.length : undefined) ?? (match ? match[2].trim() : undefined);
  if (len && supportsLength(baseType)) {
    return `${baseType}(${len.toUpperCase()})`;
  }
  return baseType;
}

function formatMssqlDefault(val: string): string {
  const trimmed = val.trim();
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    return trimmed;
  }
  const unquotedKeywords = [
    'CURRENT_TIMESTAMP',
    'GETDATE()',
    'GETUTCDATE()',
    'SYSDATETIME()',
    'SYSUTCDATETIME()',
    'SYSDATETIMEOFFSET()',
    'NEWID()',
    'NEWSEQUENTIALID()',
    'NULL'
  ];
  if (unquotedKeywords.some(k => trimmed.toUpperCase() === k) || /^-?\d+(\.\d+)?$/.test(trimmed)) {
    return `(${trimmed})`;
  }
  return `('${trimmed.replace(/'/g, "''")}')`;
}

const STRING_TYPES = new Set(['CHAR', 'VARCHAR', 'NCHAR', 'NVARCHAR', 'TEXT', 'NTEXT']);

function baseTypeName(type: string): string {
  const t = type.trim().toUpperCase();
  const paren = t.indexOf('(');
  return (paren >= 0 ? t.slice(0, paren) : t).trim();
}

/**
 * `ALTER COLUMN` resets a string column to the DATABASE default collation unless it restates
 * `COLLATE`, silently changing how the column compares and sorts (and failing unique indexes).
 * Keep the editor's collation, falling back to the column's current one.
 */
function collateClause(
  col: { type: string; collation?: string },
  old?: { type: string; collation?: string }
): string {
  if (!STRING_TYPES.has(baseTypeName(col.type))) return '';
  const name =
    col.collation || (old && STRING_TYPES.has(baseTypeName(old.type)) ? old.collation : undefined);
  if (!name) return '';
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error(`Invalid collation name: ${name}`);
  return ` COLLATE ${name}`;
}

function collationChanged(
  col: { type: string; collation?: string },
  old: { type: string; collation?: string }
): boolean {
  return (
    STRING_TYPES.has(baseTypeName(col.type)) &&
    STRING_TYPES.has(baseTypeName(old.type)) &&
    Boolean(col.collation) &&
    Boolean(old.collation) &&
    col.collation !== old.collation
  );
}

function formatIndexType(type?: string): string {
  if (!type || type === 'BTREE' || type === 'NONCLUSTERED') return 'NONCLUSTERED ';
  if (type === 'CLUSTERED') return 'CLUSTERED ';
  if (type === 'CLUSTERED COLUMNSTORE') return 'CLUSTERED COLUMNSTORE ';
  if (type === 'NONCLUSTERED COLUMNSTORE') return 'NONCLUSTERED COLUMNSTORE ';
  return `${type} `;
}

/**
 * A nonclustered columnstore index has no key columns: the catalog lists its columns as "included"
 * columns. Everything that decides whether an index "has columns" or what to put in its column list
 * must go through these, or the index looks removed and is dropped by an unrelated edit.
 */
function isNonclusteredColumnstore(indexType?: string): boolean {
  return indexType === 'NONCLUSTERED COLUMNSTORE';
}
function indexColumnList(idx: IndexDefinition): string[] {
  return isNonclusteredColumnstore(idx.indexType) ? (idx.includeColumns ?? []) : idx.columns;
}
function indexIsDefinable(idx: IndexDefinition): boolean {
  return idx.indexType === 'CLUSTERED COLUMNSTORE' || indexColumnList(idx).length > 0;
}

function buildIndexCreateSQL(
  idx: IndexDefinition,
  schemaAndTable: string,
  q: (n: string) => string
): string {
  if (idx.indexType === 'CLUSTERED COLUMNSTORE') {
    return `CREATE CLUSTERED COLUMNSTORE INDEX ${q(idx.name)} ON ${schemaAndTable};`;
  }
  const isColumnstore = idx.indexType?.includes('COLUMNSTORE');
  const unique = idx.unique && !isColumnstore ? 'UNIQUE ' : '';
  // XML and spatial indexes have their own CREATE forms (see ../shared/mssqlDdl.ts, which this mirrors).
  if (idx.indexType === 'XML' || idx.indexType === 'SPATIAL') {
    const kind = idx.indexType === 'XML' ? `${idx.isPrimaryXml ? 'PRIMARY ' : ''}XML` : 'SPATIAL';
    const cols = indexColumnList(idx).map(q).join(', ');
    const options = idx.createOptions?.trim() ? ` ${idx.createOptions.trim()}` : '';
    return `CREATE ${kind} INDEX ${q(idx.name)} ON ${schemaAndTable} (${cols})${options};`;
  }
  // A UNIQUE constraint is a constraint object: re-create it as one (a plain unique index is not the same object,
  // and a foreign key that targets it has nothing to reference).
  if (
    idx.isUniqueConstraint &&
    idx.unique &&
    !isColumnstore &&
    !idx.predicate?.trim() &&
    !(idx.includeColumns && idx.includeColumns.length > 0)
  ) {
    const clustering = idx.indexType === 'CLUSTERED' ? 'CLUSTERED' : 'NONCLUSTERED';
    const ucols = indexColumnList(idx)
      .map((c, i) => (idx.descending?.[i] ? `${q(c)} DESC` : q(c)))
      .join(', ');
    return `ALTER TABLE ${schemaAndTable} ADD CONSTRAINT ${q(idx.name)} UNIQUE ${clustering} (${ucols});`;
  }
  const typeStr = formatIndexType(idx.indexType);

  const colsSql = indexColumnList(idx)
    .map((c, i) => {
      const base = q(c);
      return idx.descending?.[i] ? `${base} DESC` : base;
    })
    .join(', ');

  let sql = `CREATE ${unique}${typeStr}INDEX ${q(idx.name)} ON ${schemaAndTable} (${colsSql})`;

  if (
    !isNonclusteredColumnstore(idx.indexType) &&
    idx.includeColumns &&
    idx.includeColumns.length > 0
  ) {
    sql += ` INCLUDE (${idx.includeColumns.map(q).join(', ')})`;
  }
  if (idx.predicate && idx.predicate.trim()) {
    sql += ` WHERE ${idx.predicate.trim()}`;
  }
  return sql + ';';
}

/** An index that enforces a UNIQUE constraint can only go with ALTER TABLE … DROP CONSTRAINT (DROP INDEX is Msg 3723). */
function buildIndexDropSQL(
  idx: { name: string; isUniqueConstraint?: boolean },
  schemaAndTable: string,
  q: (n: string) => string
): string {
  return idx.isUniqueConstraint
    ? `ALTER TABLE ${schemaAndTable} DROP CONSTRAINT ${q(idx.name)};`
    : `DROP INDEX ${q(idx.name)} ON ${schemaAndTable};`;
}

function buildColDefSQL(
  col: ColumnDefinition,
  tableName: string,
  q: (n: string) => string
): string {
  if (col.isGenerated && col.generationExpression) {
    const persisted = col.generationType === 'STORED' ? ' PERSISTED' : '';
    return `${q(col.name)} AS (${col.generationExpression})${persisted}`;
  }

  const colType = formatColumnType(col);

  if (col.isAutoIncrement) {
    return `${q(col.name)} ${colType} IDENTITY(1,1) NOT NULL`;
  }

  let line = `${q(col.name)} ${colType}${collateClause(col)}`;
  line += col.nullable && !col.isPrimaryKey ? ' NULL' : ' NOT NULL';

  if (col.defaultValue !== undefined && col.defaultValue !== null && col.defaultValue !== '') {
    const dfConstraintName = col.defaultConstraintName || `DF_${tableName}_${col.name}`;
    line += ` CONSTRAINT ${q(dfConstraintName)} DEFAULT ${formatMssqlDefault(col.defaultValue)}`;
  }

  return line;
}

function normFlags(arr?: boolean[]): boolean[] | undefined {
  return arr?.some(Boolean) ? arr : undefined;
}

function indexDiffers(oldIdx: IndexInfo, newIdx: IndexDefinition): boolean {
  const normOldType =
    (oldIdx.type ?? 'NONCLUSTERED') === 'BTREE' ? 'NONCLUSTERED' : (oldIdx.type ?? 'NONCLUSTERED');
  const normNewType =
    (newIdx.indexType ?? 'NONCLUSTERED') === 'BTREE'
      ? 'NONCLUSTERED'
      : (newIdx.indexType ?? 'NONCLUSTERED');

  const oldPred = (oldIdx.predicate ?? oldIdx.filterDefinition ?? '').trim();
  const newPred = (newIdx.predicate ?? '').trim();

  return (
    oldIdx.unique !== newIdx.unique ||
    normOldType.toUpperCase() !== normNewType.toUpperCase() ||
    JSON.stringify(oldIdx.columns) !== JSON.stringify(newIdx.columns) ||
    JSON.stringify(normFlags(oldIdx.descending)) !== JSON.stringify(normFlags(newIdx.descending)) ||
    JSON.stringify(oldIdx.includeColumns ?? []) !== JSON.stringify(newIdx.includeColumns ?? []) ||
    oldPred !== newPred
  );
}

function fkDiffers(
  oldFk: ForeignKeyInfo | ForeignKeyDefinition,
  newFk: ForeignKeyDefinition,
  defaultSchema: string
): boolean {
  const oldCols = 'columns' in oldFk ? oldFk.columns : [oldFk.column];
  const oldRefCols =
    'referencedColumns' in oldFk ? oldFk.referencedColumns : [oldFk.referencedColumn];

  const oldDel = oldFk.onDelete === 'RESTRICT' ? 'NO ACTION' : oldFk.onDelete || 'NO ACTION';
  const newDel = newFk.onDelete === 'RESTRICT' ? 'NO ACTION' : newFk.onDelete || 'NO ACTION';
  const oldUpd = oldFk.onUpdate === 'RESTRICT' ? 'NO ACTION' : oldFk.onUpdate || 'NO ACTION';
  const newUpd = newFk.onUpdate === 'RESTRICT' ? 'NO ACTION' : newFk.onUpdate || 'NO ACTION';

  return (
    JSON.stringify(oldCols) !== JSON.stringify(newFk.columns) ||
    oldFk.referencedTable !== newFk.referencedTable ||
    (oldFk.referencedSchema || defaultSchema) !== (newFk.referencedSchema || defaultSchema) ||
    JSON.stringify(oldRefCols) !== JSON.stringify(newFk.referencedColumns) ||
    oldUpd !== newUpd ||
    oldDel !== newDel
  );
}

/**
 * Run a multi-statement table change as ONE transaction. T-SQL DDL is transactional, and these methods
 * issue many separate statements (drop dependents, ALTER, re-create): without this, a failure part-way
 * (Msg 515, a duplicate key, a type mismatch) left the table with its indexes, defaults, constraints or
 * even its primary key already dropped.
 */
async function runAtomically(adapter: MSSQLAdapter, targetDb: string, fn: () => Promise<void>) {
  await adapter.beginTransaction(targetDb);
  try {
    await fn();
  } catch (err) {
    try {
      await adapter.rollback();
    } catch {
      // the server may already have rolled the transaction back
    }
    throw err;
  }
  await adapter.commit();
}

async function createTableSteps(
  this: MSSQLAdapter,
  database: string,
  definition: TableDefinition,
  schema?: string
): Promise<void> {
  const targetSchema = resolveSchema(database, schema);
  const targetDb = resolvePhysicalDatabase(database);
  const q = (n: string) => this.quoteIdentifier(n);
  const schemaAndTable = `${q(targetSchema)}.${q(definition.name)}`;

  const lines: string[] = [];

  for (const col of definition.columns) {
    lines.push('  ' + buildColDefSQL(col, definition.name, q));
  }

  const pkCols = definition.columns.filter(c => c.isPrimaryKey);
  if (pkCols.length > 0) {
    lines.push(
      `  CONSTRAINT ${q(`PK_${definition.name}`)} PRIMARY KEY (${pkCols.map(c => q(c.name)).join(', ')})`
    );
  }

  if (definition.foreignKeys && definition.foreignKeys.length > 0) {
    for (const fk of definition.foreignKeys) {
      if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
        const fkCols = fk.columns.map(q).join(', ');
        const refCols = fk.referencedColumns.map(q).join(', ');
        const refSchema = fk.referencedSchema || targetSchema;
        const fkName = fk.name || `FK_${definition.name}_${fk.columns.join('_')}`;
        let s = `  CONSTRAINT ${q(fkName)} FOREIGN KEY (${fkCols}) REFERENCES ${q(refSchema)}.${q(fk.referencedTable)} (${refCols})`;
        if (fk.onDelete && fk.onDelete !== 'NO ACTION' && fk.onDelete !== 'RESTRICT') {
          s += ` ON DELETE ${fk.onDelete}`;
        }
        if (fk.onUpdate && fk.onUpdate !== 'NO ACTION' && fk.onUpdate !== 'RESTRICT') {
          s += ` ON UPDATE ${fk.onUpdate}`;
        }
        lines.push(s);
      }
    }
  }

  if (definition.checks && definition.checks.length > 0) {
    for (let i = 0; i < definition.checks.length; i++) {
      const chk = definition.checks[i];
      if (chk.expression.trim()) {
        const chkName = chk.name || `CK_${definition.name}_${i + 1}`;
        lines.push(`  CONSTRAINT ${q(chkName)} CHECK (${chk.expression})`);
      }
    }
  }

  const createTableSql = `CREATE TABLE ${schemaAndTable} (\n${lines.join(',\n')}\n);`;
  await this.query(createTableSql, [], targetDb);

  const nonPkIndexes = (definition.indexes ?? []).filter(
    idx => !idx.isPrimary && idx.name.trim() && indexIsDefinable(idx)
  );
  for (const idx of nonPkIndexes) {
    const createIdxSql = buildIndexCreateSQL(idx, schemaAndTable, q);
    await this.query(createIdxSql, [], targetDb);
  }

  if (definition.comment) {
    await this.query(
      `EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'${escapeStringLiteral(definition.comment)}', @level0type=N'SCHEMA', @level0name=N'${escapeStringLiteral(targetSchema)}', @level1type=N'TABLE', @level1name=N'${escapeStringLiteral(definition.name)}';`,
      [],
      targetDb
    );
  }

  for (const col of definition.columns) {
    if (col.comment) {
      await this.query(
        `EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'${escapeStringLiteral(col.comment)}', @level0type=N'SCHEMA', @level0name=N'${escapeStringLiteral(targetSchema)}', @level1type=N'TABLE', @level1name=N'${escapeStringLiteral(definition.name)}', @level2type=N'COLUMN', @level2name=N'${escapeStringLiteral(col.name)}';`,
        [],
        targetDb
      );
    }
  }
}

async function editTableSteps(
  this: MSSQLAdapter,
  database: string,
  oldName: string,
  definition: TableDefinition,
  schema?: string
): Promise<void> {
  const targetSchema = resolveSchema(database, schema);
  const targetDb = resolvePhysicalDatabase(database);
  const q = (n: string) => this.quoteIdentifier(n);
  const schemaAndOldTable = `${q(targetSchema)}.${q(oldName)}`;

  // 0. Temporal table guard: refuse modifying system-versioned temporal tables
  const tables = await this.getTables(database, targetSchema);
  const currentTable = tables.find(t => t.name === oldName);
  if (
    currentTable?.temporalType === 'SYSTEM_VERSIONED_TEMPORAL_TABLE' ||
    currentTable?.temporalType === 'HISTORY' ||
    currentTable?.temporalType === 'HISTORY_TABLE'
  ) {
    throw new Error(
      `Cannot edit system-versioned temporal table '${oldName}'. Modifying temporal tables requires disabling system versioning first.`
    );
  }

  // 1. Fetch live catalog state
  const oldColumns = await this.getColumns(database, oldName, targetSchema);
  const oldIndexes = await this.getIndexes(database, oldName, targetSchema);
  const oldFKs = await this.getForeignKeys(database, oldName, targetSchema);
  const oldChecks = await this.getCheckConstraints(database, oldName, targetSchema);
  const oldPrimaryKeys = await this.getPrimaryKeys(database, oldName, targetSchema);

  const oldColMap = new Map(oldColumns.map(c => [c.name, c]));
  const newColByOriginal = new Map(definition.columns.map(c => [c.originalName ?? c.name, c]));

  // 2. Identity guard: cannot add or remove identity on existing columns
  for (const col of definition.columns) {
    const origName = col.originalName ?? col.name;
    const oldCol = oldColMap.get(origName);
    if (oldCol && Boolean(oldCol.isAutoIncrement) !== Boolean(col.isAutoIncrement)) {
      throw new Error(
        `Cannot alter identity property on existing column '${col.name}'. SQL Server does not support adding or removing IDENTITY on existing columns.`
      );
    }
  }

  // Track dropped objects to prevent duplicate DROP statements
  const droppedConstraintNames = new Set<string>();
  const droppedIndexNames = new Set<string>();

  // Determine altered and dropped columns
  const droppedColNames = new Set<string>();
  const alteredColNames = new Set<string>();

  for (const oldCol of oldColumns) {
    if (!newColByOriginal.has(oldCol.name)) {
      droppedColNames.add(oldCol.name);
    }
  }

  for (const col of definition.columns) {
    const origName = col.originalName ?? col.name;
    const oldCol = oldColMap.get(origName);
    if (!oldCol) continue;
    const oldTypeFormatted = formatColumnType(oldCol);
    const newTypeFormatted = formatColumnType(col);
    const typeChanged = oldTypeFormatted !== newTypeFormatted;
    const nullabilityChanged = Boolean(oldCol.nullable) !== Boolean(col.nullable);
    if (typeChanged || nullabilityChanged || collationChanged(col, oldCol)) {
      alteredColNames.add(origName);
    }
  }

  // Computed columns hold no data, so an edited expression (or PERSISTED flag) is applied by dropping and
  // re-adding the column. A regular column cannot become computed, or the reverse, in place: its values would go.
  const recomputedCols = new Set<string>();
  for (const col of definition.columns) {
    const origName = col.originalName ?? col.name;
    const oldCol = oldColMap.get(origName);
    if (!oldCol) continue;
    if (Boolean(oldCol.isGenerated) !== Boolean(col.isGenerated)) {
      throw new Error(
        `Cannot change column '${col.name}' between a regular and a computed column in place: its values would be lost. Add a new column and drop the old one instead.`
      );
    }
    if (
      col.isGenerated &&
      ((col.generationExpression ?? '') !== (oldCol.generationExpression ?? '') ||
        (col.generationType ?? 'VIRTUAL') !== (oldCol.generationType ?? 'VIRTUAL'))
    ) {
      recomputedCols.add(origName);
      alteredColNames.add(origName);
    }
  }

  // Objects the editor still lists that point at a column removed in this save must go with the column,
  // not be re-created over it (Msg 207). An INCLUDE list loses just the removed column.
  // A column renamed in this save is still referenced by its original name in the index/FK definitions
  // (the editor does not rewrite them; sp_rename does it in the database), so both names are live.
  const finalColNames = new Set(
    definition.columns.flatMap(c => [c.name, c.originalName].filter((n): n is string => Boolean(n)))
  );
  const isDangling = (name: string) => !finalColNames.has(name);
  // An index or FK that is dropped and re-created in this save is created AFTER sp_rename ran, so it must name the
  // column's new name; the definitions still carry the original one.
  const renamedTo = new Map(
    definition.columns
      .filter(c => c.originalName && c.originalName !== c.name)
      .map(c => [c.originalName as string, c.name])
  );
  const afterRename = (name: string) => renamedTo.get(name) ?? name;
  const keptIndexes = (definition.indexes ?? []).flatMap(idx => {
    if (idx.columns.some(isDangling)) return [];
    const include = idx.includeColumns?.filter(c => !isDangling(c));
    return [{ ...idx, includeColumns: include && include.length > 0 ? include : undefined }];
  });
  const keptForeignKeys = (definition.foreignKeys ?? []).filter(fk => !fk.columns.some(isDangling));
  const keptChecks = (definition.checks ?? []).filter(
    chk => ![...droppedColNames].some(c => matchesColumn(chk.expression, c))
  );

  // Determine if Primary Key must be dropped before column operations
  const oldPKCols = oldPrimaryKeys ?? [];
  const newPKCols = definition.columns.filter(c => c.isPrimaryKey).map(c => c.name);
  const pkChanged = JSON.stringify(oldPKCols) !== JSON.stringify(newPKCols);
  const pkNeedsDrop =
    pkChanged ||
    oldPKCols.some(colName => droppedColNames.has(colName) || alteredColNames.has(colName));

  let pkDropped = false;
  if (pkNeedsDrop && oldPKCols.length > 0) {
    const oldPkConstraintName = oldIndexes?.find(i => i.isPrimaryKey)?.name || `PK_${oldName}`;
    if (!droppedConstraintNames.has(oldPkConstraintName)) {
      // getForeignKeys() only reports FKs *from* this table — it has no visibility into other
      // tables' FKs that reference this one's primary key. Dropping the PK constraint while
      // one of those exists fails server-side (Msg 3725); check for that here and fail fast
      // with an actionable message rather than a cryptic native error, since dropping and
      // recreating another table's FK (whose full definition we'd have to re-derive) is out of
      // scope for this method.
      const referencingFks = await this.query<{ fk_name: string; referencing_table: string }>(
        `SELECT fk.name AS fk_name, t.name AS referencing_table
           FROM sys.foreign_keys fk
           JOIN sys.tables t ON t.object_id = fk.parent_object_id
           WHERE fk.referenced_object_id = OBJECT_ID(@__p1)
             AND fk.parent_object_id <> OBJECT_ID(@__p1);`,
        [`${bracketed(targetSchema)}.${bracketed(oldName)}`],
        targetDb
      );
      if (referencingFks.rows.length > 0) {
        const names = referencingFks.rows
          .map(r => `${r.fk_name} (on ${r.referencing_table})`)
          .join(', ');
        throw new Error(
          `Cannot change the primary key of '${oldName}': it's referenced by foreign key(s) ${names}. Drop or repoint those foreign keys first.`
        );
      }
      await this.query(
        `ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(oldPkConstraintName)};`,
        [],
        targetDb
      );
      droppedConstraintNames.add(oldPkConstraintName);
      pkDropped = true;
    }
  }

  // 3. Drop referencing Foreign Keys for dropped or altered columns
  for (const fk of oldFKs) {
    const fkCols: string[] =
      'columns' in fk && Array.isArray((fk as { columns?: string[] }).columns)
        ? ((fk as { columns?: string[] }).columns ?? [])
        : [fk.column];
    const referencesAffectedCol = fkCols.some(
      c => droppedColNames.has(c) || alteredColNames.has(c)
    );
    if (referencesAffectedCol && !droppedConstraintNames.has(fk.name)) {
      await this.query(
        `ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(fk.name)};`,
        [],
        targetDb
      );
      droppedConstraintNames.add(fk.name);
    }
  }

  // 4. Drop referencing Checks for dropped or altered columns
  for (const chk of oldChecks) {
    const referencesAffectedCol =
      [...droppedColNames].some(c => matchesColumn(chk.expression, c)) ||
      [...alteredColNames].some(c => matchesColumn(chk.expression, c));
    if (referencesAffectedCol && !droppedConstraintNames.has(chk.name)) {
      await this.query(
        `ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(chk.name)};`,
        [],
        targetDb
      );
      droppedConstraintNames.add(chk.name);
    }
  }

  // 5. Drop referencing non-PK Indexes for dropped or altered columns
  for (const idx of oldIndexes) {
    if (idx.isPrimaryKey) continue;
    const referencesAffectedCol =
      idx.columns.some(c => droppedColNames.has(c) || alteredColNames.has(c)) ||
      idx.includeColumns?.some(c => droppedColNames.has(c) || alteredColNames.has(c));
    if (referencesAffectedCol && !droppedIndexNames.has(idx.name)) {
      await this.query(buildIndexDropSQL(idx, schemaAndOldTable, q), [], targetDb);
      droppedIndexNames.add(idx.name);
    }
  }

  // 6. Drop default constraints and columns for removed columns
  for (const colName of droppedColNames) {
    const oldCol = oldColMap.get(colName)!;
    const hasDefault =
      oldCol.defaultConstraintName ||
      (oldCol.defaultValue !== undefined &&
        oldCol.defaultValue !== null &&
        oldCol.defaultValue !== '');
    if (hasDefault) {
      const dfName = oldCol.defaultConstraintName || `DF_${oldName}_${colName}`;
      if (!droppedConstraintNames.has(dfName)) {
        await this.query(
          `ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(dfName)};`,
          [],
          targetDb
        );
        droppedConstraintNames.add(dfName);
      }
    }
    // User-created statistics on the column block DROP COLUMN (Msg 5074); they go with it.
    const stats = await this.query<{ name: string }>(
      `SELECT s.name FROM sys.stats s
       JOIN sys.stats_columns sc ON sc.object_id = s.object_id AND sc.stats_id = s.stats_id
       JOIN sys.columns c ON c.object_id = sc.object_id AND c.column_id = sc.column_id
       WHERE s.object_id = OBJECT_ID(@__p1) AND c.name = @__p2 AND s.user_created = 1;`,
      [`${bracketed(targetSchema)}.${bracketed(oldName)}`, colName],
      targetDb
    );
    for (const row of stats.rows ?? []) {
      await this.query(`DROP STATISTICS ${schemaAndOldTable}.${q(row.name)};`, [], targetDb);
    }
    await this.query(`ALTER TABLE ${schemaAndOldTable} DROP COLUMN ${q(colName)};`, [], targetDb);
  }

  for (const origName of recomputedCols) {
    await this.query(`ALTER TABLE ${schemaAndOldTable} DROP COLUMN ${q(origName)};`, [], targetDb);
  }

  // 7. Renamed columns via sp_rename
  const currentColsMap = new Map(oldColumns.map(c => [c.name, c]));
  for (const col of definition.columns) {
    const origName = col.originalName ?? col.name;
    if (origName !== col.name && currentColsMap.has(origName) && !recomputedCols.has(origName)) {
      await this.query(
        `EXEC sp_rename N'${escapeStringLiteral(`${bracketed(targetSchema)}.${bracketed(oldName)}.${bracketed(origName)}`)}', N'${escapeStringLiteral(col.name)}', N'COLUMN';`,
        [],
        targetDb
      );
      currentColsMap.set(col.name, { ...currentColsMap.get(origName)!, name: col.name });
      currentColsMap.delete(origName);
    }
  }

  // 8. Add new columns
  for (const col of definition.columns) {
    const origName = col.originalName ?? col.name;
    if (!oldColMap.has(origName) || recomputedCols.has(origName)) {
      const colDef = buildColDefSQL(col, oldName, q);
      await this.query(`ALTER TABLE ${schemaAndOldTable} ADD ${colDef};`, [], targetDb);
    }
  }

  // 9. Alter modified columns
  for (const col of definition.columns) {
    const origName = col.originalName ?? col.name;
    const oldCol = oldColMap.get(origName);
    if (!oldCol || recomputedCols.has(origName)) continue;

    const oldTypeFormatted = formatColumnType(oldCol);
    const newTypeFormatted = formatColumnType(col);
    const typeChanged = oldTypeFormatted !== newTypeFormatted;
    const nullabilityChanged = Boolean(oldCol.nullable) !== Boolean(col.nullable);

    if (typeChanged || nullabilityChanged || collationChanged(col, oldCol)) {
      const hadDefault =
        oldCol.defaultConstraintName ||
        (oldCol.defaultValue !== undefined &&
          oldCol.defaultValue !== null &&
          oldCol.defaultValue !== '');
      if (hadDefault) {
        const dfName = oldCol.defaultConstraintName || `DF_${oldName}_${origName}`;
        if (!droppedConstraintNames.has(dfName)) {
          await this.query(
            `ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(dfName)};`,
            [],
            targetDb
          );
          droppedConstraintNames.add(dfName);
        }
      }

      const nullabilityClause = col.nullable ? 'NULL' : 'NOT NULL';
      await this.query(
        `ALTER TABLE ${schemaAndOldTable} ALTER COLUMN ${q(col.name)} ${newTypeFormatted}${collateClause(col, oldCol)} ${nullabilityClause};`,
        [],
        targetDb
      );

      if (col.defaultValue === oldCol.defaultValue && hadDefault && col.defaultValue) {
        const newDfName = `DF_${definition.name}_${col.name}`;
        await this.query(
          `ALTER TABLE ${schemaAndOldTable} ADD CONSTRAINT ${q(newDfName)} DEFAULT ${formatMssqlDefault(col.defaultValue)} FOR ${q(col.name)};`,
          [],
          targetDb
        );
      }
    }

    // Default value changes
    const oldDefault = oldCol.defaultValue;
    const newDefault = col.defaultValue;
    if (oldDefault !== newDefault) {
      if (oldDefault !== undefined && oldDefault !== null && oldDefault !== '') {
        const oldDfName = oldCol.defaultConstraintName || `DF_${oldName}_${origName}`;
        if (!droppedConstraintNames.has(oldDfName)) {
          await this.query(
            `ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(oldDfName)};`,
            [],
            targetDb
          );
          droppedConstraintNames.add(oldDfName);
        }
      }
      if (newDefault !== undefined && newDefault !== null && newDefault !== '') {
        const newDfName = `DF_${definition.name}_${col.name}`;
        await this.query(
          `ALTER TABLE ${schemaAndOldTable} ADD CONSTRAINT ${q(newDfName)} DEFAULT ${formatMssqlDefault(newDefault)} FOR ${q(col.name)};`,
          [],
          targetDb
        );
      }
    }
  }

  // 10. Recreate Primary Key if dropped
  if (pkDropped && newPKCols.length > 0) {
    await this.query(
      `ALTER TABLE ${schemaAndOldTable} ADD CONSTRAINT ${q(`PK_${definition.name}`)} PRIMARY KEY (${newPKCols.map(q).join(', ')});`,
      [],
      targetDb
    );
  }

  // 11. Foreign Key changes
  const oldFkMap = new Map(oldFKs.map(fk => [fk.name, fk]));
  const newFkMap = new Map();
  for (let i = 0; i < keptForeignKeys.length; i++) {
    const fk = keptForeignKeys[i];
    if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
      const name = fk.name || `FK_${definition.name}_${fk.columns.join('_')}`;
      newFkMap.set(name, { ...fk, name });
    }
  }

  for (const [name, oldFk] of oldFkMap) {
    const newFk = newFkMap.get(name);
    if (!newFk || fkDiffers(oldFk, newFk, targetSchema)) {
      if (!droppedConstraintNames.has(name)) {
        await this.query(
          `ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(name)};`,
          [],
          targetDb
        );
        droppedConstraintNames.add(name);
      }
    }
  }
  for (const [name, newFk] of newFkMap) {
    const oldFk = oldFkMap.get(name);
    if (!oldFk || fkDiffers(oldFk, newFk, targetSchema) || droppedConstraintNames.has(name)) {
      const fkCols = newFk.columns.map(afterRename).map(q).join(', ');
      const refCols = newFk.referencedColumns.map(q).join(', ');
      const refSchema = newFk.referencedSchema || targetSchema;
      let s = `ALTER TABLE ${schemaAndOldTable} ADD CONSTRAINT ${q(name)} FOREIGN KEY (${fkCols}) REFERENCES ${q(refSchema)}.${q(newFk.referencedTable)} (${refCols})`;
      if (newFk.onDelete && newFk.onDelete !== 'NO ACTION' && newFk.onDelete !== 'RESTRICT') {
        s += ` ON DELETE ${newFk.onDelete}`;
      }
      if (newFk.onUpdate && newFk.onUpdate !== 'NO ACTION' && newFk.onUpdate !== 'RESTRICT') {
        s += ` ON UPDATE ${newFk.onUpdate}`;
      }
      await this.query(s + ';', [], targetDb);
    }
  }

  // 12. Check Constraint changes
  const oldChkMap = new Map((oldChecks ?? []).map(c => [c.name, c]));
  const newChkMap = new Map();
  for (let i = 0; i < keptChecks.length; i++) {
    const chk = keptChecks[i];
    if (chk.expression.trim()) {
      const name = chk.name || `CK_${definition.name}_${i + 1}`;
      newChkMap.set(name, { ...chk, name });
    }
  }

  for (const [name, oldChk] of oldChkMap) {
    const newChk = newChkMap.get(name);
    if (!newChk || oldChk.expression !== newChk.expression) {
      if (!droppedConstraintNames.has(name)) {
        await this.query(
          `ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(name)};`,
          [],
          targetDb
        );
        droppedConstraintNames.add(name);
      }
    }
  }
  for (const [name, newChk] of newChkMap) {
    const oldChk = oldChkMap.get(name);
    if (!oldChk || oldChk.expression !== newChk.expression || droppedConstraintNames.has(name)) {
      await this.query(
        `ALTER TABLE ${schemaAndOldTable} ADD CONSTRAINT ${q(name)} CHECK (${newChk.expression});`,
        [],
        targetDb
      );
    }
  }

  // 13. Non-PK Index changes
  const oldIdxMap = new Map((oldIndexes ?? []).filter(i => !i.isPrimaryKey).map(i => [i.name, i]));
  const newIdxMap = new Map(
    keptIndexes
      .filter(i => !i.isPrimary && i.name.trim() && indexIsDefinable(i))
      .map(i => [i.name, i])
  );

  for (const [name, oldIdx] of oldIdxMap) {
    const newIdx = newIdxMap.get(name);
    if (!newIdx || indexDiffers(oldIdx, newIdx)) {
      if (!droppedIndexNames.has(name)) {
        await this.query(buildIndexDropSQL(oldIdx, schemaAndOldTable, q), [], targetDb);
        droppedIndexNames.add(name);
      }
    }
  }
  for (const [name, newIdx] of newIdxMap) {
    const oldIdx = oldIdxMap.get(name);
    if (!oldIdx || indexDiffers(oldIdx, newIdx) || droppedIndexNames.has(name)) {
      await this.query(
        buildIndexCreateSQL(
          {
            ...newIdx,
            columns: newIdx.columns.map(afterRename),
            includeColumns: newIdx.includeColumns?.map(afterRename)
          },
          schemaAndOldTable,
          q
        ),
        [],
        targetDb
      );
    }
  }

  // 14. Table rename
  if (oldName !== definition.name) {
    await this.query(
      `EXEC sp_rename N'${escapeStringLiteral(`${bracketed(targetSchema)}.${bracketed(oldName)}`)}', N'${escapeStringLiteral(definition.name)}', N'OBJECT';`,
      [],
      targetDb
    );
  }

  // 15. Extended properties (comments). An empty/absent comment where the table had one means "cleared":
  // the editor sends undefined for a cleared field, so compare against what the table holds now.
  const effectiveTableName = oldName !== definition.name ? definition.name : oldName;
  const epSchema = escapeStringLiteral(targetSchema);
  const epTable = escapeStringLiteral(effectiveTableName);
  const epQualified = escapeStringLiteral(
    `${bracketed(targetSchema)}.${bracketed(effectiveTableName)}`
  );
  const upsertDescription = (value: string, columnName?: string): string => {
    const level2 = columnName
      ? `, @level2type=N'COLUMN', @level2name=N'${escapeStringLiteral(columnName)}'`
      : '';
    const target = `@level0type=N'SCHEMA', @level0name=N'${epSchema}', @level1type=N'TABLE', @level1name=N'${epTable}'${level2}`;
    const minor = columnName
      ? `COLUMNPROPERTY(major_id, N'${escapeStringLiteral(columnName)}', 'ColumnId')`
      : '0';
    return `IF EXISTS (
          SELECT 1 FROM sys.extended_properties
          WHERE major_id = OBJECT_ID(N'${epQualified}') AND minor_id = ${minor} AND name = N'MS_Description'
        )
          EXEC sys.sp_updateextendedproperty @name=N'MS_Description', @value=N'${escapeStringLiteral(value)}', ${target};
        ELSE
          EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'${escapeStringLiteral(value)}', ${target};`;
  };
  const dropDescription = (columnName?: string): string => {
    const level2 = columnName
      ? `, @level2type=N'COLUMN', @level2name=N'${escapeStringLiteral(columnName)}'`
      : '';
    const minor = columnName
      ? `COLUMNPROPERTY(major_id, N'${escapeStringLiteral(columnName)}', 'ColumnId')`
      : '0';
    return `IF EXISTS (
          SELECT 1 FROM sys.extended_properties
          WHERE major_id = OBJECT_ID(N'${epQualified}') AND minor_id = ${minor} AND name = N'MS_Description'
        )
          EXEC sys.sp_dropextendedproperty @name=N'MS_Description', @level0type=N'SCHEMA', @level0name=N'${epSchema}', @level1type=N'TABLE', @level1name=N'${epTable}'${level2};`;
  };

  const oldTableComment = currentTable?.comment ?? '';
  const newTableComment = definition.comment ?? '';
  if (newTableComment !== oldTableComment) {
    await this.query(
      newTableComment ? upsertDescription(newTableComment) : dropDescription(),
      [],
      targetDb
    );
  }

  for (const col of definition.columns) {
    const oldCol = oldColMap.get(col.originalName ?? col.name);
    const oldColComment = oldCol?.comment ?? '';
    const newColComment = col.comment ?? '';
    if (newColComment !== oldColComment) {
      await this.query(
        newColComment ? upsertDescription(newColComment, col.name) : dropDescription(col.name),
        [],
        targetDb
      );
    }
  }
}

export const mssqlAdapterTableMixin: MSSQLAdapterTableMixin = {
  async createTable(
    this: MSSQLAdapter,
    database: string,
    definition: TableDefinition,
    schema?: string
  ): Promise<void> {
    await runAtomically(this, resolvePhysicalDatabase(database), () =>
      createTableSteps.call(this, database, definition, schema)
    );
  },

  async dropTable(
    this: MSSQLAdapter,
    database: string,
    table: string,
    schema?: string
  ): Promise<void> {
    const targetSchema = resolveSchema(database, schema);
    const targetDb = resolvePhysicalDatabase(database);
    const q = (n: string) => this.quoteIdentifier(n);
    const schemaAndTable = `${q(targetSchema)}.${q(table)}`;
    await this.query(`DROP TABLE ${schemaAndTable};`, [], targetDb);
  },

  async editTable(
    this: MSSQLAdapter,
    database: string,
    oldName: string,
    definition: TableDefinition,
    schema?: string
  ): Promise<void> {
    await runAtomically(this, resolvePhysicalDatabase(database), () =>
      editTableSteps.call(this, database, oldName, definition, schema)
    );
  }
};
