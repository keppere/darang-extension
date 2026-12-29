// ──────────────────────────────────────────────
// DuckDB table DDL, shared by the Table Editor's SQL preview (renderer) and DuckDBAdapter.createTable/editTable
// (worker), so the SQL the user approves is the SQL that runs. This folder is bundled into the main process:
// no store or DOM imports.
//
// DuckDB's ALTER TABLE is weak: adding a column works, and so does changing a default, but once a table has a
// PRIMARY KEY, UNIQUE, index or child foreign key a rename, drop, type change or NOT NULL fails with a dependency
// error. So an edit is either a few ALTERs (when it only adds nullable
// columns, changes defaults or comments, or adds and drops plain indexes) or a REBUILD in one transaction:
// copy the surviving data aside, drop the table, create it fresh, copy back. Nothing is renamed, because RENAME
// TO fails the same way.
// ──────────────────────────────────────────────

import type {
  CheckConstraintDefinition,
  ColumnDefinition,
  ForeignKeyDefinition,
  IndexDefinition,
  TableDefinition
} from '@shared/types/query.types';
import { duckdbColumnTypeCatalog } from './caps/tableEditor';
import { withRenamedReferences } from './renamedColumns';

export interface DuckdbTableTarget {
  catalog?: string;
  schema?: string;
}

export type DuckdbEditStrategy = 'none' | 'alter' | 'rebuild';

export interface DuckdbEditPlan {
  strategy: DuckdbEditStrategy;
  /** In run order. For a rebuild, wrap them in one transaction (`BEGIN`/`COMMIT` are not included). */
  statements: string[];
  /** The statement of a rebuild that brings the rows back, for a table with a foreign key to itself. */
  selfReferencingCopy?: SelfReferencingCopy;
}

/**
 * The engine looks for a referenced row among those that were there before the statement, so rows that refer to rows of the same
 * table go back in several steps: first those that refer to nothing, then those that refer to them, and so on.
 */
export interface SelfReferencingCopy {
  /** The entry of `statements` it stands for. */
  statement: string;
  /** Moves the rows whose references are there. Run until it changes nothing. */
  step: string[];
  /** The rows that are left. */
  remaining: string;
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const lit = (text: string) => `'${text.replace(/'/g, "''")}'`;

function qualify(target: DuckdbTableTarget, name: string): string {
  return [target.catalog, target.schema, name]
    .filter((p): p is string => !!p)
    .map(q)
    .join('.');
}

/** The type as DuckDB spells it: `DECIMAL(10,2)`, `VARCHAR[]`, a user type name as typed. */
export function duckdbTypeText(c: Pick<ColumnDefinition, 'type' | 'length' | 'isArray'>): string {
  const base = c.length ? `${c.type}(${c.length})` : c.type;
  return c.isArray ? `${base}[]` : base;
}

/** A type in one comparable spelling, whether it came from the editor or straight from the catalog. */
function normalizedType(c: ColumnDefinition): string {
  const parsed = duckdbColumnTypeCatalog.parseLoadedType?.(duckdbTypeText(c));
  return (parsed ? duckdbTypeText(parsed) : duckdbTypeText(c)).replace(/\s+/g, '').toUpperCase();
}

/** `nocase` and `nocase.noaccent` as they are; any other name quoted. */
const collationName = (name: string) => (/^[\w.]+$/.test(name) ? name : q(name));

function columnLine(c: ColumnDefinition): string {
  const parts = [q(c.name), duckdbTypeText(c)];
  if (c.collation) parts.push(`COLLATE ${collationName(c.collation)}`);
  if (c.isGenerated && c.generationExpression) {
    parts.push(`GENERATED ALWAYS AS (${c.generationExpression}) VIRTUAL`);
    return parts.join(' ');
  }
  if (c.defaultValue !== undefined && c.defaultValue !== '')
    parts.push(`DEFAULT ${c.defaultValue}`);
  if (!c.nullable || c.isPrimaryKey) parts.push('NOT NULL');
  return parts.join(' ');
}

/** Key columns in the order the primary index lists them, else the order of the columns. */
function primaryKeyColumns(def: TableDefinition): string[] {
  const flagged = def.columns.filter(c => c.isPrimaryKey).map(c => c.name);
  const primary = def.indexes.find(i => i.isPrimary);
  const byIndex = primary?.columns ?? [];
  return byIndex.length === flagged.length && byIndex.every(c => flagged.includes(c))
    ? byIndex
    : flagged;
}

/** Column lists that carry a UNIQUE constraint: a column flag, or an index that backs a constraint. */
function uniqueKeys(def: TableDefinition): string[][] {
  const keys: string[][] = def.columns
    .filter(c => c.isUnique && !c.isPrimaryKey)
    .map(c => [c.name]);
  for (const i of def.indexes) {
    if (i.isUniqueConstraint && !i.isPrimary) keys.push(i.columns);
  }
  const seen = new Set<string>();
  return keys.filter(k => {
    const id = JSON.stringify(k);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

const DUCKDB_FK_ACTIONS = new Set(['NO ACTION', 'RESTRICT']);

function normalizeAction(action?: string): string {
  if (!action) return 'NO ACTION';
  const upper = action.trim().toUpperCase();
  return DUCKDB_FK_ACTIONS.has(upper) ? upper : 'NO ACTION';
}

function foreignKeyLine(fk: ForeignKeyDefinition, target: DuckdbTableTarget): string {
  const ref = [fk.referencedSchema ?? target.schema, fk.referencedTable]
    .filter((p): p is string => !!p)
    .map(q)
    .join('.');
  const action = (kind: 'DELETE' | 'UPDATE', value: string) => {
    const norm = normalizeAction(value);
    return norm === 'NO ACTION' ? '' : ` ON ${kind} ${norm}`;
  };
  return (
    `CONSTRAINT ${q(fk.name)} FOREIGN KEY (${fk.columns.map(q).join(', ')}) ` +
    `REFERENCES ${ref} (${fk.referencedColumns.map(q).join(', ')})` +
    action('DELETE', fk.onDelete) +
    action('UPDATE', fk.onUpdate)
  );
}

function checkLine(chk: CheckConstraintDefinition): string {
  return `CONSTRAINT ${q(chk.name)} CHECK (${chk.expression})`;
}

/** Plain secondary indexes: not the primary key, not a UNIQUE constraint. */
function secondaryIndexes(def: TableDefinition): IndexDefinition[] {
  return def.indexes.filter(i => !i.isPrimary && !i.isUniqueConstraint);
}

function indexStatement(table: string, idx: IndexDefinition, target: DuckdbTableTarget): string {
  const cols = idx.columns.map((c, i) => (idx.expressions?.[i] ? `(${c})` : q(c)));
  return `CREATE ${idx.unique ? 'UNIQUE ' : ''}INDEX ${q(idx.name)} ON ${qualify(target, table)} (${cols.join(', ')})`;
}

function commentStatements(def: TableDefinition, target: DuckdbTableTarget): string[] {
  const out: string[] = [];
  const table = qualify(target, def.name);
  if (def.comment) out.push(`COMMENT ON TABLE ${table} IS ${lit(def.comment)}`);
  for (const c of def.columns) {
    if (c.comment) out.push(`COMMENT ON COLUMN ${table}.${q(c.name)} IS ${lit(c.comment)}`);
  }
  return out;
}

function createTableStatement(def: TableDefinition, target: DuckdbTableTarget): string {
  const lines = def.columns.map(columnLine);
  const pk = primaryKeyColumns(def);
  if (pk.length) lines.push(`PRIMARY KEY (${pk.map(q).join(', ')})`);
  for (const key of uniqueKeys(def)) lines.push(`UNIQUE (${key.map(q).join(', ')})`);
  for (const fk of def.foreignKeys ?? []) lines.push(foreignKeyLine(fk, target));
  for (const chk of def.checks ?? []) lines.push(checkLine(chk));
  return `CREATE TABLE ${qualify(target, def.name)} (\n  ${lines.join(',\n  ')}\n)`;
}

/** CREATE TABLE, its indexes and its comments. */
export function buildDuckdbCreateStatements(
  def: TableDefinition,
  target: DuckdbTableTarget = {}
): string[] {
  return [
    createTableStatement(def, target),
    ...secondaryIndexes(def).map(i => indexStatement(def.name, i, target)),
    ...commentStatements(def, target)
  ];
}

// ── Editing ───────────────────────────────────────────────

const same = (a: string | undefined, b: string | undefined) =>
  (a ?? '').trim() === (b ?? '').trim();

function foreignKeyId(fk: ForeignKeyDefinition): string {
  // DuckDB discards a constraint's name, so a renamed key is not a change.
  return JSON.stringify([
    fk.columns,
    fk.referencedSchema ?? '',
    fk.referencedTable,
    fk.referencedColumns,
    normalizeAction(fk.onDelete),
    normalizeAction(fk.onUpdate)
  ]);
}

const indexId = (i: IndexDefinition) =>
  JSON.stringify([i.name, i.columns, i.unique, i.expressions ?? []]);

/**
 * The statements that turn `initial` (the table as it is now) into `def`. `initial` columns are matched by name;
 * a column in `def` is the same column when its `originalName` is one of them.
 */
export function planDuckdbEdit(
  edited: TableDefinition,
  initial: TableDefinition,
  target: DuckdbTableTarget = {}
): DuckdbEditPlan {
  const def = withRenamedReferences(edited, initial, target.schema);
  const oldByName = new Map(initial.columns.map(c => [c.name, c]));
  const survivors = def.columns.filter(c => c.originalName && oldByName.has(c.originalName));
  const added = def.columns.filter(c => !(c.originalName && oldByName.has(c.originalName)));
  const droppedCount = initial.columns.length - survivors.length;

  // What an in-place ALTER can express.
  let alterable = def.name === initial.name && droppedCount === 0;
  // New columns must come last, and the old ones keep their order.
  const order = def.columns.map(c => c.originalName ?? '');
  const firstAdded = def.columns.findIndex(c => !(c.originalName && oldByName.has(c.originalName)));
  if (
    firstAdded !== -1 &&
    def.columns.slice(firstAdded).some(c => oldByName.has(c.originalName ?? ''))
  ) {
    alterable = false;
  }
  if (
    order.slice(0, survivors.length).join('\u0000') !==
    initial.columns.map(c => c.name).join('\u0000')
  ) {
    alterable = false;
  }

  const alters: string[] = [];
  const table = qualify(target, initial.name);
  for (const c of survivors) {
    const old = oldByName.get(c.originalName!)!;
    if (c.name !== old.name || normalizedType(c) !== normalizedType(old)) alterable = false;
    if (!same(c.collation?.toLowerCase(), old.collation?.toLowerCase())) alterable = false;
    if (!!c.isGenerated !== !!old.isGenerated) alterable = false;
    if (c.isGenerated && !same(c.generationExpression, old.generationExpression)) alterable = false;
    if (!!c.isPrimaryKey !== !!old.isPrimaryKey) alterable = false;
    if (!!c.isUnique !== !!old.isUnique) alterable = false;
    if (!!c.nullable !== !!old.nullable) alterable = false;
    if (!same(c.defaultValue, old.defaultValue)) {
      alters.push(
        c.defaultValue
          ? `ALTER TABLE ${table} ALTER COLUMN ${q(c.name)} SET DEFAULT ${c.defaultValue}`
          : `ALTER TABLE ${table} ALTER COLUMN ${q(c.name)} DROP DEFAULT`
      );
    }
  }
  for (const c of added) {
    // NOT NULL, a key or a generated column adds a constraint, which DuckDB refuses on a table with dependents.
    if (!c.nullable || c.isPrimaryKey || c.isUnique || c.isGenerated) alterable = false;
    alters.push(`ALTER TABLE ${table} ADD COLUMN ${columnLine(c)}`);
  }

  // Key sets, foreign keys and checks can only change by rebuild.
  if (
    JSON.stringify(primaryKeyColumns(def)) !== JSON.stringify(primaryKeyColumns(initial)) ||
    JSON.stringify(
      uniqueKeys(def)
        .map(k => k.join('\u0000'))
        .sort()
    ) !==
      JSON.stringify(
        uniqueKeys(initial)
          .map(k => k.join('\u0000'))
          .sort()
      ) ||
    JSON.stringify((def.foreignKeys ?? []).map(foreignKeyId).sort()) !==
      JSON.stringify((initial.foreignKeys ?? []).map(foreignKeyId).sort()) ||
    JSON.stringify((def.checks ?? []).map(c => c.expression.trim()).sort()) !==
      JSON.stringify((initial.checks ?? []).map(c => c.expression.trim()).sort())
  ) {
    alterable = false;
  }

  const oldIdx = new Map(secondaryIndexes(initial).map(i => [i.name, i]));
  const newIdx = new Map(secondaryIndexes(def).map(i => [i.name, i]));
  const indexDrops = [...oldIdx.values()].filter(
    i => !newIdx.has(i.name) || indexId(newIdx.get(i.name)!) !== indexId(i)
  );
  const indexAdds = [...newIdx.values()].filter(
    i => !oldIdx.has(i.name) || indexId(oldIdx.get(i.name)!) !== indexId(i)
  );

  const commentChanges: string[] = [];
  const newTable = qualify(target, def.name);
  if (!same(def.comment, initial.comment)) {
    commentChanges.push(
      `COMMENT ON TABLE ${newTable} IS ${def.comment ? lit(def.comment) : 'NULL'}`
    );
  }
  for (const c of def.columns) {
    const old = c.originalName ? oldByName.get(c.originalName) : undefined;
    if (!same(c.comment, old?.comment) && (c.comment || old?.comment)) {
      commentChanges.push(
        `COMMENT ON COLUMN ${newTable}.${q(c.name)} IS ${c.comment ? lit(c.comment) : 'NULL'}`
      );
    }
  }

  if (alterable) {
    const statements = [
      ...indexDrops.map(i => `DROP INDEX ${qualify(target, i.name)}`),
      ...alters,
      ...indexAdds.map(i => indexStatement(def.name, i, target)),
      ...commentChanges
    ];
    return { strategy: statements.length ? 'alter' : 'none', statements };
  }

  return { strategy: 'rebuild', ...rebuildPlan(def, initial, target) };
}

function selfReferencingCopy(
  statement: string,
  keys: ForeignKeyDefinition[],
  table: string,
  { table: copy, ready }: { table: string; ready: string }
): SelfReferencingCopy {
  const isThere = keys.map(fk => {
    const isEmpty = fk.columns.map(c => `${copy}.${q(c)} IS NULL`);
    const matches = fk.columns.map(
      (c, i) => `parent.${q(fk.referencedColumns[i])} = ${copy}.${q(c)}`
    );
    return `(${isEmpty.join(' OR ')} OR EXISTS (SELECT 1 FROM ${table} AS parent WHERE ${matches.join(' AND ')}))`;
  });
  return {
    statement,
    step: [
      `CREATE TABLE ${ready} AS SELECT rowid AS id FROM ${copy} WHERE ${isThere.join(' AND ')}`,
      `${statement} WHERE rowid IN (SELECT id FROM ${ready})`,
      `DELETE FROM ${copy} WHERE rowid IN (SELECT id FROM ${ready})`,
      `DROP TABLE ${ready}`
    ],
    remaining: `SELECT count(*) AS count FROM ${copy}`
  };
}

function rebuildPlan(
  def: TableDefinition,
  initial: TableDefinition,
  target: DuckdbTableTarget
): Omit<DuckdbEditPlan, 'strategy'> {
  const oldByName = new Map(initial.columns.map(c => [c.name, c]));
  const survivors = def.columns.filter(c => c.originalName && oldByName.has(c.originalName));
  const tmpName = `__darang_tmp_${initial.name}`;
  const tmp = qualify(target, tmpName);
  // Generated columns hold no data; everything else that survives is copied across.
  const copied = survivors.filter(
    c => !c.isGenerated && !oldByName.get(c.originalName!)?.isGenerated
  );

  const out: string[] = [];
  if (copied.length) {
    const select = copied.map(c => {
      const old = oldByName.get(c.originalName!)!;
      const source = q(old.name);
      let value =
        normalizedType(c) === normalizedType(old)
          ? source
          : `CAST(${source} AS ${duckdbTypeText(c)})`;
      const setsNotNullWithDefault =
        old.nullable !== false &&
        (!c.nullable || c.isPrimaryKey) &&
        c.defaultValue !== undefined &&
        c.defaultValue !== '';
      if (setsNotNullWithDefault) {
        value = `COALESCE(${value}, ${c.defaultValue})`;
      }
      return `${value} AS ${q(c.name)}`;
    });
    out.push(
      `CREATE TABLE ${tmp} AS SELECT ${select.join(', ')} FROM ${qualify(target, initial.name)}`
    );
  }
  out.push(`DROP TABLE ${qualify(target, initial.name)}`);
  out.push(...buildDuckdbCreateStatements(def, target));
  if (copied.length) {
    const names = copied.map(c => q(c.name)).join(', ');
    const table = qualify(target, def.name);
    const copyBack = `INSERT INTO ${table} (${names}) SELECT ${names} FROM ${tmp}`;
    out.push(copyBack, `DROP TABLE ${tmp}`);
    const selfKeys = (def.foreignKeys ?? []).filter(
      fk =>
        fk.referencedTable.toLowerCase() === def.name.toLowerCase() &&
        (fk.referencedSchema ?? target.schema) === target.schema
    );
    if (selfKeys.length > 0) {
      return {
        statements: out,
        selfReferencingCopy: selfReferencingCopy(copyBack, selfKeys, table, {
          table: tmp,
          ready: qualify(target, `${tmpName}_ready`)
        })
      };
    }
  }
  return { statements: out };
}

/** The SQL the editor shows: one script, a rebuild wrapped in its transaction. */
export function buildDuckdbPreviewSql(
  def: TableDefinition,
  mode: 'create' | 'edit',
  initial: TableDefinition | undefined,
  target: DuckdbTableTarget = {}
): string {
  if (mode === 'create' || !initial) {
    return buildDuckdbCreateStatements(def, target).join(';\n\n') + ';';
  }
  const plan = planDuckdbEdit(def, initial, target);
  if (plan.strategy === 'none') return '-- No changes detected.';
  const body = plan.statements.join(';\n\n') + ';';
  return plan.strategy === 'rebuild'
    ? `-- DuckDB cannot alter this table in place, so it is rebuilt in one transaction.\n${
        plan.selfReferencingCopy
          ? '-- The table refers to itself: its rows go back in several steps, a referenced row before those that refer to it.\n'
          : ''
      }BEGIN TRANSACTION;\n\n${body}\n\nCOMMIT;`
    : body;
}
