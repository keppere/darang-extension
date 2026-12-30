import type {
  TableDefinition,
  ColumnDefinition,
  ForeignKeyDefinition,
  IndexDefinition
} from '@shared/types/query.types';

const q = (n: string) => `[${n.replace(/]/g, ']]')}]`;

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

function formatColumnType(col: ColumnDefinition): string {
  const cleanType = col.type.trim().toUpperCase();
  const match = cleanType.match(/^(.*?)\(([^)]+)\)$/);
  const baseType = match ? match[1].trim() : cleanType;
  const len = col.length ?? (match ? match[2].trim() : undefined);
  if (len && supportsLength(baseType)) {
    return `${baseType}(${len.toUpperCase()})`;
  }
  return baseType;
}

export function formatMssqlDefault(val: string): string {
  const trimmed = val.trim();
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    return trimmed;
  }
  if (/^N?'/i.test(trimmed) && trimmed.endsWith("'")) {
    return `(${trimmed})`;
  }
  const unquotedKeywords = [
    'CURRENT_TIMESTAMP',
    'CURRENT_USER',
    'SESSION_USER',
    'SYSTEM_USER',
    'NULL'
  ];
  // A call, a sequence or bytes: as text, the column would get the words instead of their value.
  const isExpression =
    /^[a-z_][\w.]*\(.*\)$/is.test(trimmed) || /^(next\s+value\s+for\s|0x[0-9a-f]*$)/i.test(trimmed);
  if (
    isExpression ||
    unquotedKeywords.some(k => trimmed.toUpperCase() === k) ||
    /^-?\d+(\.\d+)?$/.test(trimmed)
  ) {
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
export function indexIsDefinable(idx: IndexDefinition): boolean {
  return idx.indexType === 'CLUSTERED COLUMNSTORE' || indexColumnList(idx).length > 0;
}

/** An index that enforces a UNIQUE constraint can only go with ALTER TABLE … DROP CONSTRAINT (DROP INDEX is Msg 3723). */
function buildIndexDropSQL(
  idx: { name: string; isUniqueConstraint?: boolean },
  schemaAndTable: string
): string {
  return idx.isUniqueConstraint
    ? `ALTER TABLE ${schemaAndTable} DROP CONSTRAINT ${q(idx.name)};`
    : `DROP INDEX ${q(idx.name)} ON ${schemaAndTable};`;
}

export function buildIndexCreateSQL(idx: IndexDefinition, schemaAndTable: string): string {
  if (idx.indexType === 'CLUSTERED COLUMNSTORE') {
    return `CREATE CLUSTERED COLUMNSTORE INDEX ${q(idx.name)} ON ${schemaAndTable};`;
  }

  const isColumnstore = idx.indexType?.includes('COLUMNSTORE');
  const options = idx.createOptions?.trim() ? ` ${idx.createOptions.trim()}` : '';
  const unique = idx.unique && !isColumnstore ? 'UNIQUE ' : '';
  // XML and spatial indexes have their own CREATE forms: PRIMARY XML / secondary `USING XML INDEX …`, and
  // a tessellation with a bounding box for geometry.
  if (idx.indexType === 'XML' || idx.indexType === 'SPATIAL') {
    const kind = idx.indexType === 'XML' ? `${idx.isPrimaryXml ? 'PRIMARY ' : ''}XML` : 'SPATIAL';
    const cols = indexColumnList(idx).map(q).join(', ');
    return `CREATE ${kind} INDEX ${q(idx.name)} ON ${schemaAndTable} (${cols})${options};`;
  }
  // A UNIQUE constraint is a constraint object, not just a unique index: re-create it as one, or it is
  // missing from the copy (and a foreign key that targets it has nothing to reference).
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
    return `ALTER TABLE ${schemaAndTable} ADD CONSTRAINT ${q(idx.name)} UNIQUE ${clustering} (${ucols})${options};`;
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
  return `${sql}${options};`;
}

export function buildColDefSQL(col: ColumnDefinition, tableName: string): string {
  if (col.isGenerated && col.generationExpression) {
    const persisted = col.generationType === 'STORED' ? ' PERSISTED' : '';
    return `${q(col.name)} AS (${col.generationExpression})${persisted}`;
  }

  const colType = formatColumnType(col);

  if (col.isAutoIncrement) {
    // Both end up inside IDENTITY(...): only integers are written, anything else falls back to 1.
    const integer = (value: string | undefined) =>
      value !== undefined && /^-?\d+$/.test(value.trim()) ? value.trim() : '1';
    const seed = integer(col.identitySeed);
    const incr = integer(col.identityIncrement);
    return `${q(col.name)} ${colType} IDENTITY(${seed},${incr}) NOT NULL`;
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

function indexDiffers(a: IndexDefinition, b: IndexDefinition): boolean {
  const normA =
    (a.indexType ?? 'NONCLUSTERED') === 'BTREE' ? 'NONCLUSTERED' : (a.indexType ?? 'NONCLUSTERED');
  const normB =
    (b.indexType ?? 'NONCLUSTERED') === 'BTREE' ? 'NONCLUSTERED' : (b.indexType ?? 'NONCLUSTERED');

  return (
    a.unique !== b.unique ||
    normA !== normB ||
    JSON.stringify(a.columns) !== JSON.stringify(b.columns) ||
    JSON.stringify(normFlags(a.descending)) !== JSON.stringify(normFlags(b.descending)) ||
    JSON.stringify(a.includeColumns ?? []) !== JSON.stringify(b.includeColumns ?? []) ||
    (a.predicate ?? '').trim() !== (b.predicate ?? '').trim()
  );
}

function fkDiffers(
  oldFk: ForeignKeyDefinition,
  newFk: ForeignKeyDefinition,
  defaultSchema: string
): boolean {
  const oldDel = oldFk.onDelete === 'RESTRICT' ? 'NO ACTION' : oldFk.onDelete || 'NO ACTION';
  const newDel = newFk.onDelete === 'RESTRICT' ? 'NO ACTION' : newFk.onDelete || 'NO ACTION';
  const oldUpd = oldFk.onUpdate === 'RESTRICT' ? 'NO ACTION' : oldFk.onUpdate || 'NO ACTION';
  const newUpd = newFk.onUpdate === 'RESTRICT' ? 'NO ACTION' : newFk.onUpdate || 'NO ACTION';

  return (
    JSON.stringify(oldFk.columns) !== JSON.stringify(newFk.columns) ||
    oldFk.referencedTable !== newFk.referencedTable ||
    (oldFk.referencedSchema || defaultSchema) !== (newFk.referencedSchema || defaultSchema) ||
    JSON.stringify(oldFk.referencedColumns) !== JSON.stringify(newFk.referencedColumns) ||
    oldUpd !== newUpd ||
    oldDel !== newDel
  );
}

export function escapeStringLiteral(str: string): string {
  return str.replace(/'/g, "''");
}

/** `[name]` with `]` doubled: the form `sp_rename` and `OBJECT_ID` parse back into the real name. */
export function bracketed(name: string): string {
  return `[${name.replace(/]/g, ']]')}]`;
}

/** The stored text of the object keeps the old name until the object is altered. */
export function renameObjectSql(schema: string, from: string, to: string): string {
  const qualified = `${bracketed(schema)}.${bracketed(from)}`;
  return `EXEC sp_rename N'${escapeStringLiteral(qualified)}', N'${escapeStringLiteral(to)}', N'OBJECT';`;
}

export function matchesColumn(expression: string, columnName: string): boolean {
  const escaped = columnName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:\\[${escaped}\\]|\\b${escaped}\\b)`, 'i').test(expression);
}

/** What the edit-mode builder shares between its phases. */
interface EditContext {
  def: TableDefinition;
  oldDef: TableDefinition;
  effectiveSchema: string;
  schemaAndOldTable: string;
  statements: string[];
  oldColMap: Map<string, ColumnDefinition>;
  droppedConstraintNames: Set<string>;
  droppedIndexNames: Set<string>;
  droppedColNames: Set<string>;
  alteredColNames: Set<string>;
  newPKCols: string[];
  pkDropped: boolean;
}

/** What the column phase hands to the constraint phase. */
interface ColumnPhaseResult {
  keptIndexes: IndexDefinition[];
  keptForeignKeys: ForeignKeyDefinition[];
  keptChecks: NonNullable<TableDefinition['checks']>;
  afterRename: (name: string) => string;
}

function buildCreateTableSQL(
  def: TableDefinition,
  schemaAndTable: string,
  effectiveSchema: string,
  storedOn?: string
): string {
  const lines: string[] = [];

  for (const col of def.columns) {
    lines.push('  ' + buildColDefSQL(col, def.name));
  }

  const pkCols = def.columns.filter(c => c.isPrimaryKey);
  if (pkCols.length > 0) {
    // Keep the key's real name and clustering: a primary key that is NONCLUSTERED because another index is
    // the clustered one would otherwise come back clustered, and that second CLUSTERED index then fails (Msg 1902).
    const pkIdx = def.indexes?.find(i => i.isPrimary);
    const pkName = pkIdx?.name || `PK_${def.name}`;
    const clustering = pkIdx?.indexType === 'NONCLUSTERED' ? ' NONCLUSTERED' : '';
    const options = pkIdx?.createOptions ? ` ${pkIdx.createOptions}` : '';
    lines.push(
      `  CONSTRAINT ${q(pkName)} PRIMARY KEY${clustering} (${pkCols.map(c => q(c.name)).join(', ')})${options}`
    );
  }

  if (def.foreignKeys && def.foreignKeys.length > 0) {
    for (const fk of def.foreignKeys) {
      if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
        const fkCols = fk.columns.map(q).join(', ');
        const refCols = fk.referencedColumns.map(q).join(', ');
        const refSchema = fk.referencedSchema || effectiveSchema;
        const fkName = fk.name || `FK_${def.name}_${fk.columns.join('_')}`;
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

  if (def.checks && def.checks.length > 0) {
    for (let i = 0; i < def.checks.length; i++) {
      const chk = def.checks[i];
      if (chk.expression.trim()) {
        const chkName = chk.name || `CK_${def.name}_${i + 1}`;
        lines.push(`  CONSTRAINT ${q(chkName)} CHECK (${chk.expression})`);
      }
    }
  }

  let sql = `CREATE TABLE ${schemaAndTable} (\n${lines.join(',\n')}\n)${storedOn ? ` ON ${storedOn}` : ''};`;

  const nonPkIndexes = (def.indexes ?? []).filter(
    idx => !idx.isPrimary && idx.name.trim() && indexIsDefinable(idx)
  );
  if (nonPkIndexes.length > 0) {
    sql += '\n';
    for (const idx of nonPkIndexes) {
      sql += '\n' + buildIndexCreateSQL(idx, schemaAndTable);
    }
  }

  const commentLines: string[] = [];
  if (def.comment) {
    commentLines.push(
      `EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'${escapeStringLiteral(def.comment)}', @level0type=N'SCHEMA', @level0name=N'${effectiveSchema}', @level1type=N'TABLE', @level1name=N'${def.name}';`
    );
  }
  for (const col of def.columns) {
    if (col.comment) {
      commentLines.push(
        `EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'${escapeStringLiteral(col.comment)}', @level0type=N'SCHEMA', @level0name=N'${effectiveSchema}', @level1type=N'TABLE', @level1name=N'${def.name}', @level2type=N'COLUMN', @level2name=N'${col.name}';`
      );
    }
  }

  if (commentLines.length > 0) {
    sql += '\n\n' + commentLines.join('\n');
  }

  return sql;
}

/** Edit mode, phase 1: the primary key, foreign keys and checks that must go before columns change. */
function startEdit(
  def: TableDefinition,
  oldDef: TableDefinition,
  effectiveSchema: string
): EditContext {
  const statements: string[] = [];
  const schemaAndOldTable = `${q(effectiveSchema)}.${q(oldDef.name)}`;

  const oldColMap = new Map(oldDef.columns.map(c => [c.name, c]));
  const newColByOriginal = new Map(def.columns.map(c => [c.originalName ?? c.name, c]));

  // Track dropped objects to prevent duplicate DROP statements
  const droppedConstraintNames = new Set<string>();
  const droppedIndexNames = new Set<string>();

  // Determine altered and dropped columns
  const droppedColNames = new Set<string>();
  const alteredColNames = new Set<string>();

  for (const oldCol of oldDef.columns) {
    if (!newColByOriginal.has(oldCol.name)) {
      droppedColNames.add(oldCol.name);
    }
  }

  for (const col of def.columns) {
    const origName = col.originalName ?? col.name;
    const oldCol = oldColMap.get(origName);
    if (!oldCol) continue;
    const oldTypeFormatted = formatColumnType(oldCol);
    const newTypeFormatted = formatColumnType(col);
    const typeChanged = oldTypeFormatted !== newTypeFormatted;
    const nullabilityChanged = oldCol.nullable !== col.nullable;
    if (typeChanged || nullabilityChanged || collationChanged(col, oldCol)) {
      alteredColNames.add(origName);
    }
  }

  // Determine if Primary Key must be dropped before column operations
  const oldPKCols = oldDef.columns.filter(c => c.isPrimaryKey).map(c => c.name);
  const newPKCols = def.columns.filter(c => c.isPrimaryKey).map(c => c.name);
  const pkChanged = JSON.stringify(oldPKCols) !== JSON.stringify(newPKCols);
  const pkNeedsDrop =
    pkChanged ||
    oldPKCols.some(colName => droppedColNames.has(colName) || alteredColNames.has(colName));

  let pkDropped = false;
  if (pkNeedsDrop && oldPKCols.length > 0) {
    const oldPkConstraintName = oldDef.indexes?.find(i => i.isPrimary)?.name || `PK_${oldDef.name}`;
    if (!droppedConstraintNames.has(oldPkConstraintName)) {
      statements.push(
        `ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(oldPkConstraintName)};`
      );
      droppedConstraintNames.add(oldPkConstraintName);
      pkDropped = true;
    }
  }

  // 1. Drop referencing Foreign Keys for dropped or altered columns
  for (const fk of oldDef.foreignKeys ?? []) {
    const referencesAffectedCol = fk.columns.some(
      c => droppedColNames.has(c) || alteredColNames.has(c)
    );
    if (referencesAffectedCol && !droppedConstraintNames.has(fk.name)) {
      statements.push(`ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(fk.name)};`);
      droppedConstraintNames.add(fk.name);
    }
  }

  // 2. Drop referencing Checks for dropped or altered columns
  for (const chk of oldDef.checks ?? []) {
    const referencesAffectedCol =
      [...droppedColNames].some(c => matchesColumn(chk.expression, c)) ||
      [...alteredColNames].some(c => matchesColumn(chk.expression, c));
    if (referencesAffectedCol && !droppedConstraintNames.has(chk.name)) {
      statements.push(`ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(chk.name)};`);
      droppedConstraintNames.add(chk.name);
    }
  }

  return {
    def,
    oldDef,
    effectiveSchema,
    schemaAndOldTable,
    statements,
    oldColMap,
    droppedConstraintNames,
    droppedIndexNames,
    droppedColNames,
    alteredColNames,
    newPKCols,
    pkDropped
  };
}

/** Edit mode, phase 2: computed columns, dependent indexes, then dropped, renamed, added and altered columns. */
function applyColumnChanges(ctx: EditContext): ColumnPhaseResult {
  const {
    def,
    oldDef,
    effectiveSchema,
    schemaAndOldTable,
    statements,
    oldColMap,
    droppedConstraintNames,
    droppedIndexNames,
    droppedColNames,
    alteredColNames
  } = ctx;
  // Computed columns hold no data, so an edited expression (or PERSISTED flag) is applied by dropping and
  // re-adding the column. A regular column cannot become computed, or the reverse, in place: its values would go.
  const recomputedCols = new Set<string>();
  for (const col of def.columns) {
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
    def.columns.flatMap(c => [c.name, c.originalName].filter((n): n is string => Boolean(n)))
  );
  const isDangling = (name: string) => !finalColNames.has(name);
  // Re-created after sp_rename: name the column's new name (see MSSQLAdapter.table.ts).
  const renamedTo = new Map(
    def.columns
      .filter(c => c.originalName && c.originalName !== c.name)
      .map(c => [c.originalName as string, c.name])
  );
  const afterRename = (name: string) => renamedTo.get(name) ?? name;
  const keptIndexes = (def.indexes ?? []).flatMap(idx => {
    if (idx.columns.some(isDangling)) return [];
    const include = idx.includeColumns?.filter(c => !isDangling(c));
    return [{ ...idx, includeColumns: include && include.length > 0 ? include : undefined }];
  });
  const keptForeignKeys = (def.foreignKeys ?? []).filter(fk => !fk.columns.some(isDangling));
  const keptChecks = (def.checks ?? []).filter(
    chk => ![...droppedColNames].some(c => matchesColumn(chk.expression, c))
  );

  // 3. Drop referencing non-PK Indexes for dropped or altered columns
  const indexesToRecreateAfterAlter: IndexDefinition[] = [];
  for (const idx of oldDef.indexes ?? []) {
    if (idx.isPrimary) continue;
    const referencesAffectedCol =
      idx.columns.some(c => droppedColNames.has(c) || alteredColNames.has(c)) ||
      idx.includeColumns?.some(c => droppedColNames.has(c) || alteredColNames.has(c));
    if (referencesAffectedCol && !droppedIndexNames.has(idx.name)) {
      statements.push(buildIndexDropSQL(idx, schemaAndOldTable));
      droppedIndexNames.add(idx.name);
      if (
        idx.columns.some(c => alteredColNames.has(c)) &&
        !idx.columns.some(c => droppedColNames.has(c))
      ) {
        indexesToRecreateAfterAlter.push(idx);
      }
    }
  }

  // 4. Drop default constraints and columns for removed columns
  for (const colName of droppedColNames) {
    const oldCol = oldColMap.get(colName)!;
    const hasDefault =
      oldCol.defaultConstraintName ||
      (oldCol.defaultValue !== undefined &&
        oldCol.defaultValue !== null &&
        oldCol.defaultValue !== '');
    if (hasDefault) {
      const dfName = oldCol.defaultConstraintName || `DF_${oldDef.name}_${colName}`;
      if (!droppedConstraintNames.has(dfName)) {
        statements.push(`ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(dfName)};`);
        droppedConstraintNames.add(dfName);
      }
    }
    statements.push(`ALTER TABLE ${schemaAndOldTable} DROP COLUMN ${q(colName)};`);
  }

  for (const origName of recomputedCols) {
    statements.push(`ALTER TABLE ${schemaAndOldTable} DROP COLUMN ${q(origName)};`);
  }

  // 5. Renamed columns via sp_rename (bare new name, schema-qualified old name)
  const currentColsMap = new Map(oldDef.columns.map(c => [c.name, c]));
  for (const col of def.columns) {
    const origName = col.originalName ?? col.name;
    if (origName !== col.name && currentColsMap.has(origName) && !recomputedCols.has(origName)) {
      statements.push(
        `EXEC sp_rename N'${escapeStringLiteral(`${bracketed(effectiveSchema)}.${bracketed(oldDef.name)}.${bracketed(origName)}`)}', N'${escapeStringLiteral(col.name)}', N'COLUMN';`
      );
      currentColsMap.set(col.name, { ...currentColsMap.get(origName)!, name: col.name });
      currentColsMap.delete(origName);
    }
  }

  // 6. New columns (ADD)
  for (const col of def.columns) {
    const origName = col.originalName ?? col.name;
    if (!oldColMap.has(origName) || recomputedCols.has(origName)) {
      statements.push(`ALTER TABLE ${schemaAndOldTable} ADD ${buildColDefSQL(col, oldDef.name)};`);
    }
  }

  // 7. Alter columns (drop existing default before ALTER COLUMN, then ALTER COLUMN, then restore default)
  for (const col of def.columns) {
    const origName = col.originalName ?? col.name;
    const oldCol = oldColMap.get(origName);
    if (!oldCol || recomputedCols.has(origName)) continue;

    const oldTypeFormatted = formatColumnType(oldCol);
    const newTypeFormatted = formatColumnType(col);
    const typeChanged = oldTypeFormatted !== newTypeFormatted;
    const nullabilityChanged = oldCol.nullable !== col.nullable;

    if (typeChanged || nullabilityChanged || collationChanged(col, oldCol)) {
      // Drop default constraint before ALTER COLUMN if column had a default
      const hadDefault =
        oldCol.defaultConstraintName ||
        (oldCol.defaultValue !== undefined &&
          oldCol.defaultValue !== null &&
          oldCol.defaultValue !== '');
      if (hadDefault) {
        const dfName = oldCol.defaultConstraintName || `DF_${oldDef.name}_${origName}`;
        if (!droppedConstraintNames.has(dfName)) {
          statements.push(`ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(dfName)};`);
          droppedConstraintNames.add(dfName);
        }
      }

      const nullabilityClause = col.nullable ? 'NULL' : 'NOT NULL';
      statements.push(
        `ALTER TABLE ${schemaAndOldTable} ALTER COLUMN ${q(col.name)} ${newTypeFormatted}${collateClause(col, oldCol)} ${nullabilityClause};`
      );

      // Re-add default constraint if the column continues to have a default and wasn't changed below
      if (col.defaultValue === oldCol.defaultValue && hadDefault && col.defaultValue) {
        const newDfName = oldCol.defaultConstraintName || `DF_${def.name}_${col.name}`;
        statements.push(
          `ALTER TABLE ${schemaAndOldTable} ADD CONSTRAINT ${q(newDfName)} DEFAULT ${formatMssqlDefault(col.defaultValue)} FOR ${q(col.name)};`
        );
      }
    }

    // Default value changes (DROP CONSTRAINT then ADD CONSTRAINT)
    const oldDefault = oldCol.defaultValue;
    const newDefault = col.defaultValue;
    if (oldDefault !== newDefault) {
      if (oldDefault !== undefined && oldDefault !== null && oldDefault !== '') {
        const oldDfName = oldCol.defaultConstraintName || `DF_${oldDef.name}_${origName}`;
        if (!droppedConstraintNames.has(oldDfName)) {
          statements.push(`ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(oldDfName)};`);
          droppedConstraintNames.add(oldDfName);
        }
      }
      if (newDefault !== undefined && newDefault !== null && newDefault !== '') {
        const newDfName = oldCol.defaultConstraintName || `DF_${def.name}_${col.name}`;
        statements.push(
          `ALTER TABLE ${schemaAndOldTable} ADD CONSTRAINT ${q(newDfName)} DEFAULT ${formatMssqlDefault(newDefault)} FOR ${q(col.name)};`
        );
      }
    }
  }

  return { keptIndexes, keptForeignKeys, keptChecks, afterRename };
}

/** Edit mode, phase 3: the primary key, FK, check and index sync, the table rename and comments. */
function applyConstraintChanges(ctx: EditContext, kept: ColumnPhaseResult): void {
  const {
    def,
    oldDef,
    effectiveSchema,
    schemaAndOldTable,
    statements,
    oldColMap,
    droppedConstraintNames,
    droppedIndexNames,
    newPKCols,
    pkDropped
  } = ctx;
  const { keptIndexes, keptForeignKeys, keptChecks, afterRename } = kept;
  // 8. Recreate Primary Key if dropped
  if (pkDropped && newPKCols.length > 0) {
    statements.push(
      `ALTER TABLE ${schemaAndOldTable} ADD CONSTRAINT ${q(`PK_${def.name}`)} PRIMARY KEY (${newPKCols.map(q).join(', ')});`
    );
  }

  // 9. Foreign Key changes (sync new and modified FKs)
  const oldFkMap = new Map((oldDef.foreignKeys ?? []).map(fk => [fk.name, fk]));
  const newFkMap = new Map();
  for (let i = 0; i < keptForeignKeys.length; i++) {
    const fk = keptForeignKeys[i];
    if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
      const name = fk.name || `FK_${def.name}_${fk.columns.join('_')}`;
      newFkMap.set(name, { ...fk, name });
    }
  }

  for (const [name, oldFk] of oldFkMap) {
    const newFk = newFkMap.get(name);
    if (!newFk || fkDiffers(oldFk, newFk, effectiveSchema)) {
      if (!droppedConstraintNames.has(name)) {
        statements.push(`ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(name)};`);
        droppedConstraintNames.add(name);
      }
    }
  }
  for (const [name, newFk] of newFkMap) {
    const oldFk = oldFkMap.get(name);
    if (!oldFk || fkDiffers(oldFk, newFk, effectiveSchema) || droppedConstraintNames.has(name)) {
      const fkCols = newFk.columns.map(afterRename).map(q).join(', ');
      const refCols = newFk.referencedColumns.map(q).join(', ');
      const refSchema = newFk.referencedSchema || effectiveSchema;
      let s = `ALTER TABLE ${schemaAndOldTable} ADD CONSTRAINT ${q(name)} FOREIGN KEY (${fkCols}) REFERENCES ${q(refSchema)}.${q(newFk.referencedTable)} (${refCols})`;
      if (newFk.onDelete && newFk.onDelete !== 'NO ACTION' && newFk.onDelete !== 'RESTRICT') {
        s += ` ON DELETE ${newFk.onDelete}`;
      }
      if (newFk.onUpdate && newFk.onUpdate !== 'NO ACTION' && newFk.onUpdate !== 'RESTRICT') {
        s += ` ON UPDATE ${newFk.onUpdate}`;
      }
      statements.push(s + ';');
    }
  }

  // 10. Check Constraint changes (sync new and modified checks)
  const oldChkMap = new Map((oldDef.checks ?? []).map(c => [c.name, c]));
  const newChkMap = new Map();
  for (let i = 0; i < keptChecks.length; i++) {
    const chk = keptChecks[i];
    if (chk.expression.trim()) {
      const name = chk.name || `CK_${def.name}_${i + 1}`;
      newChkMap.set(name, { ...chk, name });
    }
  }

  for (const [name, oldChk] of oldChkMap) {
    const newChk = newChkMap.get(name);
    if (!newChk || oldChk.expression !== newChk.expression) {
      if (!droppedConstraintNames.has(name)) {
        statements.push(`ALTER TABLE ${schemaAndOldTable} DROP CONSTRAINT ${q(name)};`);
        droppedConstraintNames.add(name);
      }
    }
  }
  for (const [name, newChk] of newChkMap) {
    const oldChk = oldChkMap.get(name);
    if (!oldChk || oldChk.expression !== newChk.expression || droppedConstraintNames.has(name)) {
      statements.push(
        `ALTER TABLE ${schemaAndOldTable} ADD CONSTRAINT ${q(name)} CHECK (${newChk.expression});`
      );
    }
  }

  // 11. Index changes (sync new and modified non-PK indexes)
  const oldIdxMap = new Map((oldDef.indexes ?? []).filter(i => !i.isPrimary).map(i => [i.name, i]));
  const newIdxMap = new Map(
    keptIndexes
      .filter(i => !i.isPrimary && i.name.trim() && indexIsDefinable(i))
      .map(i => [i.name, i])
  );

  for (const [name, oldIdx] of oldIdxMap) {
    const newIdx = newIdxMap.get(name);
    if (!newIdx || indexDiffers(oldIdx, newIdx)) {
      if (!droppedIndexNames.has(name)) {
        statements.push(buildIndexDropSQL(oldIdx, schemaAndOldTable));
        droppedIndexNames.add(name);
      }
    }
  }
  for (const [name, newIdx] of newIdxMap) {
    const oldIdx = oldIdxMap.get(name);
    if (!oldIdx || indexDiffers(oldIdx, newIdx) || droppedIndexNames.has(name)) {
      statements.push(
        buildIndexCreateSQL(
          {
            ...newIdx,
            columns: newIdx.columns.map(afterRename),
            includeColumns: newIdx.includeColumns?.map(afterRename)
          },
          schemaAndOldTable
        )
      );
    }
  }

  // 12. Table rename
  if (oldDef.name !== def.name) {
    statements.push(
      `EXEC sp_rename N'${escapeStringLiteral(`${bracketed(effectiveSchema)}.${bracketed(oldDef.name)}`)}', N'${escapeStringLiteral(def.name)}', N'OBJECT';`
    );
  }

  // 13. Comments / Extended Properties
  const currentTable = oldDef.name !== def.name ? def.name : oldDef.name;
  if ((def.comment ?? '') !== (oldDef.comment ?? '')) {
    if (!def.comment) {
      statements.push(
        `EXEC sys.sp_dropextendedproperty @name=N'MS_Description', @level0type=N'SCHEMA', @level0name=N'${escapeStringLiteral(effectiveSchema)}', @level1type=N'TABLE', @level1name=N'${escapeStringLiteral(currentTable)}';`
      );
    } else if (!oldDef.comment) {
      statements.push(
        `EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'${escapeStringLiteral(def.comment)}', @level0type=N'SCHEMA', @level0name=N'${escapeStringLiteral(effectiveSchema)}', @level1type=N'TABLE', @level1name=N'${escapeStringLiteral(currentTable)}';`
      );
    } else {
      statements.push(
        `EXEC sys.sp_updateextendedproperty @name=N'MS_Description', @value=N'${escapeStringLiteral(def.comment)}', @level0type=N'SCHEMA', @level0name=N'${escapeStringLiteral(effectiveSchema)}', @level1type=N'TABLE', @level1name=N'${escapeStringLiteral(currentTable)}';`
      );
    }
  }

  for (const col of def.columns) {
    const origName = col.originalName ?? col.name;
    const oldCol = oldColMap.get(origName);
    if ((col.comment ?? '') !== (oldCol?.comment ?? '')) {
      if (!col.comment) {
        statements.push(
          `EXEC sys.sp_dropextendedproperty @name=N'MS_Description', @level0type=N'SCHEMA', @level0name=N'${escapeStringLiteral(effectiveSchema)}', @level1type=N'TABLE', @level1name=N'${escapeStringLiteral(currentTable)}', @level2type=N'COLUMN', @level2name=N'${escapeStringLiteral(col.name)}';`
        );
      } else if (!oldCol?.comment) {
        statements.push(
          `EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'${escapeStringLiteral(col.comment)}', @level0type=N'SCHEMA', @level0name=N'${escapeStringLiteral(effectiveSchema)}', @level1type=N'TABLE', @level1name=N'${escapeStringLiteral(currentTable)}', @level2type=N'COLUMN', @level2name=N'${escapeStringLiteral(col.name)}';`
        );
      } else {
        statements.push(
          `EXEC sys.sp_updateextendedproperty @name=N'MS_Description', @value=N'${escapeStringLiteral(col.comment)}', @level0type=N'SCHEMA', @level0name=N'${escapeStringLiteral(effectiveSchema)}', @level1type=N'TABLE', @level1name=N'${escapeStringLiteral(currentTable)}', @level2type=N'COLUMN', @level2name=N'${escapeStringLiteral(col.name)}';`
        );
      }
    }
  }
}

export function buildMssqlPreviewSQL(
  def: TableDefinition,
  mode: 'create' | 'edit',
  initialDefinition?: TableDefinition,
  schema: string = 'dbo',
  /** The partition scheme and column of the rows (`[scheme]([column])`). */
  storedOn?: string
): string {
  const effectiveSchema = def.schema || initialDefinition?.schema || schema || 'dbo';
  const schemaAndTable = `${q(effectiveSchema)}.${q(def.name)}`;

  if (mode === 'create') {
    return buildCreateTableSQL(def, schemaAndTable, effectiveSchema, storedOn);
  }

  // ── Edit Mode ──────────────────────────────────────────────────────────────
  const oldDef = initialDefinition;
  if (!oldDef) {
    return '-- No initial table structure loaded to compute SQL diff.';
  }

  if (
    oldDef.isVirtual ||
    oldDef.temporalType === 'SYSTEM_VERSIONED_TEMPORAL_TABLE' ||
    oldDef.temporalType === 'HISTORY' ||
    oldDef.temporalType === 'HISTORY_TABLE'
  ) {
    return '-- System-versioned temporal tables cannot be modified directly via visual table editor.\n-- Modifying temporal tables requires disabling system versioning first.';
  }

  const ctx = startEdit(def, oldDef, effectiveSchema);
  const kept = applyColumnChanges(ctx);
  applyConstraintChanges(ctx, kept);
  const statements = ctx.statements;

  if (statements.length === 0) {
    return (
      '-- No pending changes — showing the current table definition for reference.\n\n' +
      buildMssqlPreviewSQL(def, 'create', undefined, effectiveSchema)
    );
  }

  return statements.join('\n');
}
