import type { ColumnInfo } from '@shared/types/query.types';
import {
  buildPostgresMaterializedViewDDL,
  mapPostgresToMysqlDefault,
  mapPostgresToMysqlType
} from './postgresqlExportSql';
import { log as rootLog } from '@host/main/log';
import { errorMessage } from '@shared/utils/errors';
import { quoteBacktick, quoteDouble, sequenceKey, type DatabaseAdapter } from '@host/main/dialects';
import {
  buildOwnedBySql,
  loadOwnedSequences,
  qualifiedSequence,
  type OwnedSequence
} from './postgresqlSequences';

const log = rootLog.child('export');

interface IdentityRow {
  attname: string;
  attidentity: 'a' | 'd';
  seqstart: string | null;
  seqincrement: string;
  seqmin: string;
  seqmax: string;
  seqcache: string;
  seqcycle: boolean;
  /** The bounds a sequence of the column's type has when it is not told any. */
  type_min: string;
  type_max: string;
}

/** The options of the identity's sequence that are not the ones a new one gets. */
function identityOptions(row: IdentityRow): string {
  if (row.seqstart === null) return '';
  const isDescending = row.seqincrement.startsWith('-');
  const [min, max] = isDescending ? [row.type_min, '-1'] : ['1', row.type_max];
  const options = [
    row.seqstart !== (isDescending ? row.seqmax : row.seqmin) && `START WITH ${row.seqstart}`,
    row.seqincrement !== '1' && `INCREMENT BY ${row.seqincrement}`,
    row.seqmin !== min && `MINVALUE ${row.seqmin}`,
    row.seqmax !== max && `MAXVALUE ${row.seqmax}`,
    row.seqcache !== '1' && `CACHE ${row.seqcache}`,
    row.seqcycle && 'CYCLE'
  ].filter(Boolean);
  return options.length > 0 ? ` (${options.join(' ')})` : '';
}

/**
 * The `GENERATED … AS IDENTITY` clause of each identity column.
 */
export async function getPgIdentityColumns(
  adapter: DatabaseAdapter,
  database: string,
  schema: string,
  table: string
): Promise<Map<string, string>> {
  const res = await adapter.query<IdentityRow>(
    `SELECT a.attname, a.attidentity, s.seqstart::text, s.seqincrement::text, s.seqmin::text, s.seqmax::text,
              s.seqcache::text, s.seqcycle,
              CASE t.typname WHEN 'int2' THEN '-32768' WHEN 'int4' THEN '-2147483648'
                ELSE '-9223372036854775808' END AS type_min,
              CASE t.typname WHEN 'int2' THEN '32767' WHEN 'int4' THEN '2147483647'
                ELSE '9223372036854775807' END AS type_max
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_type t ON t.oid = a.atttypid
         LEFT JOIN pg_sequence s ON s.seqrelid =
              pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname)::regclass
        WHERE n.nspname = $1 AND c.relname = $2 AND a.attidentity IN ('a', 'd')`,
    [schema, table],
    database
  );
  return new Map(
    res.rows.map(row => [
      row.attname,
      `GENERATED ${row.attidentity === 'a' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY${identityOptions(row)}`
    ])
  );
}

/**
 * The sequence's last handed-out value (`pg_sequence_last_value`) and whether it counts down, or undefined when it
 * was never used or is unreadable.
 */
async function readIdentityLastValue(
  adapter: DatabaseAdapter,
  database: string,
  qualifiedTable: string,
  column: string
): Promise<{ lastValue: string; descending: boolean } | undefined> {
  try {
    const res = await adapter.query<{ last_value: string | null; descending: boolean | null }>(
      `SELECT pg_catalog.pg_sequence_last_value(seq.oid)::text AS last_value,
              (SELECT s.seqincrement < 0 FROM pg_catalog.pg_sequence s WHERE s.seqrelid = seq.oid) AS descending
         FROM (SELECT pg_catalog.pg_get_serial_sequence($1, $2)::regclass AS oid) seq`,
      [qualifiedTable, column],
      database
    );
    const row = res.rows[0];
    if (!row?.last_value) return undefined;
    return { lastValue: row.last_value, descending: row.descending === true };
  } catch (err) {
    log.warn('Could not read an identity sequence position; resetting it from the loaded rows', {
      error: errorMessage(err)
    });
    return undefined;
  }
}

/**
 * `SELECT setval(...)` statements that put each identity column's sequence where the source had it
 * (never below the largest loaded id), so the next server-generated id neither collides nor repeats an
 * id the source already handed out. A sequence the source never used has no position to copy: it
 * moves past the loaded rows, `is_called` false when the table is empty (next id = 1) and true
 * otherwise (next id = MAX + 1).
 */
export async function buildIdentityResetSQL(
  adapter: DatabaseAdapter,
  database: string,
  schema: string,
  table: string
): Promise<string[]> {
  const names = [...(await getPgIdentityColumns(adapter, database, schema, table)).keys()];
  if (names.length === 0) return [];
  const qt = `${quoteDouble(schema)}.${quoteDouble(table)}`;
  const statements: string[] = [];
  for (const col of names) {
    const qc = quoteDouble(col);
    const seqArg = `'${qt.replace(/'/g, "''")}', '${col.replace(/'/g, "''")}'`;
    const position = await readIdentityLastValue(adapter, database, qt, col);
    if (position !== undefined && /^-?\d+$/.test(position.lastValue)) {
      const { lastValue } = position;
      const [pick, edge] = position.descending ? ['LEAST', 'MIN'] : ['GREATEST', 'MAX'];
      statements.push(
        `SELECT setval(pg_get_serial_sequence(${seqArg}), ` +
          `${pick}(${lastValue}, COALESCE((SELECT ${edge}(${qc}) FROM ${qt}), ${lastValue})), true);`
      );
    } else {
      statements.push(
        `SELECT setval(pg_get_serial_sequence(${seqArg}), ` +
          `COALESCE((SELECT MAX(${qc}) FROM ${qt}), 1), ` +
          `(SELECT MAX(${qc}) FROM ${qt}) IS NOT NULL);`
      );
    }
  }
  return statements;
}

/** PostgreSQL → MySQL `CREATE TABLE` (type-mapped columns, PK, secondary keys). */
export async function buildPostgresToMysqlTableDdl(
  source: DatabaseAdapter,
  database: string,
  table: string,
  schema: string
): Promise<string> {
  const columns = await source.getColumns(database, table, schema);
  const q = quoteBacktick;
  const lines: string[] = [];

  for (const col of columns) {
    // Keep the mapper's canonical casing — uppercasing the whole string corrupts types
    // that carry string content, e.g. enum('a','b') -> ENUM('A','B').
    const colType = mapPostgresToMysqlType(col.type);
    let line = `  ${q(col.name)} ${colType}`;
    if (!col.nullable) {
      line += ' NOT NULL';
    }
    if (col.defaultValue !== undefined && col.defaultValue !== null) {
      line += ` DEFAULT ${mapPostgresToMysqlDefault(col.defaultValue, colType)}`;
    }
    if (col.isAutoIncrement) {
      line += ' AUTO_INCREMENT';
    }
    lines.push(line);
  }

  const pkCols = columns.filter(c => c.isPrimaryKey);
  if (pkCols.length > 0) {
    lines.push(`  PRIMARY KEY (${pkCols.map(c => q(c.name)).join(', ')})`);
  }

  let ddl = `CREATE TABLE ${q(table)} (\n${lines.join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`;

  const indexes = await source.getIndexes(database, table, schema);
  for (const idx of indexes) {
    if (idx.name.endsWith('_pkey') || idx.name === 'PRIMARY') continue;
    const keyword = idx.unique ? 'UNIQUE KEY' : 'KEY';
    const cols = idx.columns.map(c => q(c)).join(', ');
    ddl += `\nALTER TABLE ${q(table)} ADD ${keyword} ${q(idx.name)} (${cols});`;
  }

  return ddl;
}

interface PartitionInfo {
  relkind: string;
  partkeydef: string | null;
  parent_name: string | null;
  parent_schema: string | null;
  partbound: string | null;
}

/**
 * One column line of a PostgreSQL → PostgreSQL `CREATE TABLE`. `ownedSequence` is the exported sequence the
 * column's `nextval` default reads: the column names it instead of `SERIAL`, which would create a second one.
 */
function postgresColumnLine(
  col: ColumnInfo,
  identityCols: Map<string, string>,
  ownedSequence: OwnedSequence | undefined
): string {
  let colType = col.type;
  let defaultValue = col.defaultValue;
  let identityClause = '';

  const identity = identityCols.get(col.name);
  if (identity) {
    identityClause = ` ${identity}`;
    defaultValue = undefined;
  } else if (ownedSequence) {
    const sequenceRegclass = qualifiedSequence(ownedSequence).replace(/'/g, "''");
    defaultValue = `nextval('${sequenceRegclass}'::regclass)`;
  } else if (col.isAutoIncrement) {
    const lowerType = col.type.toLowerCase();
    if (lowerType.includes('bigint')) {
      colType = 'BIGSERIAL';
    } else if (lowerType.includes('smallint')) {
      colType = 'SMALLSERIAL';
    } else {
      colType = 'SERIAL';
    }
    defaultValue = undefined;
  }

  let line = `  ${quoteDouble(col.name)} ${colType}`;
  if (!col.nullable) {
    line += ' NOT NULL';
  }
  line += identityClause;
  if (col.isGenerated && col.generationExpression) {
    // A PostgreSQL 18 VIRTUAL column is written STORED: the keyword fails on every older server, and the
    // dump does not know which server loads it. The values read the same either way.
    line += ` GENERATED ALWAYS AS (${col.generationExpression}) STORED`;
  } else if (defaultValue !== undefined && defaultValue !== null) {
    line += ` DEFAULT ${defaultValue}`;
  }
  return line;
}

interface TableConstraint {
  name: string;
  /** As `pg_get_constraintdef` writes it: with the order of its columns, INCLUDE, DEFERRABLE, NO INHERIT and so on. */
  definition: string;
  /** The index that comes with a key. */
  index_name: string | null;
  is_inherited: boolean;
  is_not_valid: boolean;
}

/** The keys, exclusions and checks of a table. Its foreign keys are added later, and NOT NULL is of the column. */
async function loadConstraints(
  source: DatabaseAdapter,
  database: string,
  table: string,
  schema: string
): Promise<TableConstraint[]> {
  const { rows } = await source.query<TableConstraint>(
    `SELECT con.conname AS name, pg_catalog.pg_get_constraintdef(con.oid) AS definition,
            i.relname AS index_name, con.coninhcount > 0 AS is_inherited,
            NOT con.convalidated AS is_not_valid
       FROM pg_catalog.pg_constraint con
       JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_catalog.pg_class i ON i.oid = con.conindid
      WHERE n.nspname = $1 AND c.relname = $2 AND con.contype IN ('p', 'u', 'x', 'c')
      ORDER BY position(con.contype::text IN 'puxc'), con.conname`,
    [schema, table],
    database
  );
  return rows;
}

const constraintSql = ({ name, definition }: TableConstraint) =>
  `CONSTRAINT ${quoteDouble(name)} ${definition}`;
const addConstraintSql = (schema: string, table: string, constraint: TableConstraint) =>
  `ALTER TABLE ${quoteDouble(schema)}.${quoteDouble(table)} ADD ${constraintSql(constraint)};`;

/** The checks that are `NOT VALID`: rows from before them may break them, and `CREATE TABLE` would check those too. */
export async function buildNotValidChecksSql(
  source: DatabaseAdapter,
  database: string,
  table: string,
  schema: string
): Promise<string[]> {
  const constraints = await loadConstraints(source, database, table, schema);
  return constraints
    .filter(c => c.is_not_valid && !c.is_inherited)
    .map(c => addConstraintSql(schema, table, c));
}

async function loadPartitionInfo(
  source: DatabaseAdapter,
  database: string,
  table: string,
  schema: string
): Promise<PartitionInfo | null> {
  try {
    const partRes = await source.query<PartitionInfo>(
      `
          SELECT
            c.relkind,
            pg_catalog.pg_get_partkeydef(c.oid) AS partkeydef,
            parent.relname AS parent_name,
            parent_ns.nspname AS parent_schema,
            pg_catalog.pg_get_expr(c.relpartbound, c.oid) AS partbound
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          LEFT JOIN pg_catalog.pg_inherits inh ON inh.inhrelid = c.oid
          LEFT JOIN pg_catalog.pg_class parent ON parent.oid = inh.inhparent
          LEFT JOIN pg_catalog.pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
          WHERE n.nspname = $1 AND c.relname = $2
        `,
      [schema, table],
      database
    );
    return partRes.rows[0] ?? null;
  } catch {
    return null;
  }
}

/** Index names a partition inherits from its parent (they are created with the parent's index). */
async function loadInheritedIndexNames(
  source: DatabaseAdapter,
  database: string,
  table: string,
  schema: string
): Promise<Set<string>> {
  const names = new Set<string>();
  try {
    const inhIdxRes = await source.query<{ index_name: string }>(
      `
            SELECT i.relname AS index_name
            FROM pg_class t
            JOIN pg_index ix ON t.oid = ix.indrelid
            JOIN pg_class i ON ix.indexrelid = i.oid
            JOIN pg_namespace n ON t.relnamespace = n.oid
            JOIN pg_inherits inh ON inh.inhrelid = ix.indexrelid
            WHERE n.nspname = $1 AND t.relname = $2
          `,
      [schema, table],
      database
    );
    for (const row of inhIdxRes.rows) {
      names.add(row.index_name);
    }
  } catch {
    // Ignore: best-effort introspection
  }
  return names;
}

const SQL_IDENTIFIER = '"(?:[^"]|"")+"|[A-Za-z_\\u0080-\\uffff][\\w$\\u0080-\\uffff]*';
const INDEX_DEFINITION_TAIL = new RegExp(
  `^CREATE (?:UNIQUE )?INDEX (?:${SQL_IDENTIFIER}) ON (?:ONLY )?(?:${SQL_IDENTIFIER})(?:\\.(?:${SQL_IDENTIFIER}))? USING (.+)$`,
  's'
);
const PLAIN_INDEX_TAIL = new RegExp(
  `^\\w+ \\((?:${SQL_IDENTIFIER})(?:, (?:${SQL_IDENTIFIER}))*\\)$`
);

/**
 * Everything after `USING` in a `pg_get_indexdef` statement (method, keys, INCLUDE, WHERE, WITH, …), or
 * undefined when the index is only plain columns, which the column list of `getIndexes` already writes.
 * The table name and `ONLY` (printed for a partitioned parent) are left out: the caller writes the target's.
 */
function nonPlainIndexTail(indexdef: string): string | undefined {
  const tail = INDEX_DEFINITION_TAIL.exec(indexdef.trim())?.[1];
  if (!tail || PLAIN_INDEX_TAIL.test(tail)) return undefined;
  return tail;
}

/** The server's own definition of each index of a table, by index name (empty when the catalog cannot be read). */
async function loadIndexDefinitions(
  source: DatabaseAdapter,
  database: string,
  table: string,
  schema: string
): Promise<Map<string, string>> {
  const definitions = new Map<string, string>();
  try {
    const res = await source.query<{ index_name: string; indexdef: string }>(
      `
        SELECT i.relname AS index_name,
               pg_catalog.pg_get_indexdef(ix.indexrelid) AS indexdef
        FROM pg_catalog.pg_index ix
        JOIN pg_catalog.pg_class t ON t.oid = ix.indrelid
        JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = $2
      `,
      [schema, table],
      database
    );
    for (const row of res.rows) {
      definitions.set(row.index_name, row.indexdef);
    }
  } catch (err) {
    log.warn('Could not read index definitions; indexes are exported from their column lists', {
      error: errorMessage(err)
    });
  }
  return definitions;
}

/**
 * PostgreSQL → PostgreSQL `CREATE TABLE`: identity, owned sequences, generated columns, checks, exclusions,
 * partitions, indexes, comments; without the checks of `buildNotValidChecksSql`. `exportedSequences` (`schema.name`) are the sequences the export creates
 * before its tables; a column that owns one reads it and the table makes it the owner.
 */
export async function buildPostgresTableDdl(
  source: DatabaseAdapter,
  database: string,
  table: string,
  schema: string,
  exportedSequences: ReadonlySet<string> = new Set()
): Promise<string> {
  const columns = await source.getColumns(database, table, schema);
  const q = quoteDouble;
  const qSchema = quoteDouble(schema);

  const identityCols = await getPgIdentityColumns(source, database, schema, table);
  const ownedSequences = new Map(
    [...(await loadOwnedSequences(source, database, schema, table))].filter(([, sequence]) =>
      exportedSequences.has(sequenceKey(sequence.schema, sequence.name))
    )
  );
  const lines = columns.map(col =>
    postgresColumnLine(col, identityCols, ownedSequences.get(col.name))
  );

  const constraints = (await loadConstraints(source, database, table, schema)).filter(
    c => !c.is_not_valid
  );
  lines.push(...constraints.map(constraint => `  ${constraintSql(constraint)}`));

  const partInfo = await loadPartitionInfo(source, database, table, schema);

  let ddl: string;
  if (partInfo?.parent_name && partInfo.partbound) {
    const parentTargetSchema = partInfo.parent_schema || schema;
    const subPartitionClause = partInfo.partkeydef ? ` PARTITION BY ${partInfo.partkeydef}` : '';
    ddl = `CREATE TABLE ${qSchema}.${q(table)} PARTITION OF ${quoteDouble(parentTargetSchema)}.${q(partInfo.parent_name)} ${partInfo.partbound}${subPartitionClause};`;
    for (const constraint of constraints.filter(c => !c.is_inherited)) {
      ddl += `\n${addConstraintSql(schema, table, constraint)}`;
    }
  } else {
    const partitionClause = partInfo?.partkeydef ? ` PARTITION BY ${partInfo.partkeydef}` : '';
    ddl = `CREATE TABLE ${qSchema}.${q(table)} (\n${lines.join(',\n')}\n)${partitionClause};`;
  }

  for (const [column, sequence] of ownedSequences) {
    ddl += `\n${buildOwnedBySql(sequence, schema, table, column)}`;
  }

  const inheritedIndexNames = partInfo?.parent_name
    ? await loadInheritedIndexNames(source, database, table, schema)
    : new Set<string>();

  const ofConstraints = new Set(constraints.map(c => c.index_name));
  const indexes = await source.getIndexes(database, table, schema);
  const indexDefs = await loadIndexDefinitions(source, database, table, schema);
  for (const idx of indexes) {
    if (ofConstraints.has(idx.name) || inheritedIndexNames.has(idx.name)) continue;
    const def = indexDefs.get(idx.name);
    const keyword = idx.unique ? 'UNIQUE INDEX' : 'INDEX';
    const target = `${qSchema}.${q(table)}`;
    const definitionTail = def ? nonPlainIndexTail(def) : undefined;
    if (definitionTail) {
      ddl += `\nCREATE ${keyword} ${q(idx.name)} ON ${target} USING ${definitionTail};`;
      continue;
    }
    const cols = idx.columns.map(c => q(c)).join(', ');
    const usingClause =
      idx.type && idx.type.toUpperCase() !== 'BTREE' ? ` USING ${idx.type.toUpperCase()}` : '';
    ddl += `\nCREATE ${keyword} ${q(idx.name)} ON ${target}${usingClause} (${cols});`;
  }

  try {
    const tblCommentRes = await source.query<{ description: string | null }>(
      `SELECT obj_description(($1 || '.' || $2)::regclass, 'pg_class') AS description`,
      [qSchema, q(table)],
      database
    );
    const tblComment = tblCommentRes.rows[0]?.description;
    if (tblComment) {
      ddl += `\nCOMMENT ON TABLE ${qSchema}.${q(table)} IS '${tblComment.replace(/'/g, "''")}';`;
    }
  } catch {
    // skip table comment on failure
  }

  for (const col of columns) {
    if (col.comment) {
      ddl += `\nCOMMENT ON COLUMN ${qSchema}.${q(table)}.${q(col.name)} IS '${col.comment.replace(/'/g, "''")}';`;
    }
  }

  return ddl;
}

/** `CREATE INDEX` statements of a materialized view, each ending in `;`. */
export async function getMaterializedViewIndexDefs(
  adapter: DatabaseAdapter,
  database: string,
  schema: string,
  viewName: string
): Promise<string[]> {
  try {
    const idxRes = await adapter.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY indexname`,
      [schema, viewName],
      database
    );
    return idxRes.rows
      .map(r => r.indexdef.trim().replace(/;+\s*$/, ''))
      .filter(Boolean)
      .map(def => def + ';');
  } catch {
    return [];
  }
}

/** `CREATE MATERIALIZED VIEW … WITH NO DATA` plus its indexes, for a dump. */
export async function getMaterializedViewDDL(
  source: DatabaseAdapter,
  database: string,
  viewName: string,
  schema: string
): Promise<string> {
  const viewDef = source.getMaterializedView
    ? await source.getMaterializedView(database, viewName, schema)
    : await source.getView(database, viewName, schema);
  const indexDefs = await getMaterializedViewIndexDefs(source, database, schema, viewName);
  return buildPostgresMaterializedViewDDL(schema, viewDef.name, viewDef.body, indexDefs);
}
