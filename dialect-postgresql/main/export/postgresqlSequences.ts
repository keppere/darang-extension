import { log } from '@host/main/log';
import { errorMessage } from '@shared/utils/errors';
import {
  commonExportStrategy as commonStrategy,
  quoteDouble,
  type ExportDialectStrategy,
  type DatabaseAdapter
} from '@host/main/dialects';

const sequenceLog = log.child('export-sequences');

/** What `pg_sequence` stores for one sequence (the bigints as BigInt, so int8 limits stay exact). */
export interface SequenceDefinition {
  dataType: string;
  start: bigint;
  increment: bigint;
  minValue: bigint;
  maxValue: bigint;
  cache: bigint;
  cycle: boolean;
}

/** The sequence a column owns (`pg_depend` type `a`, what `SERIAL` creates): name and schema. */
export interface OwnedSequence {
  schema: string;
  name: string;
}

const TYPE_LIMITS: Record<string, { min: bigint; max: bigint }> = {
  smallint: { min: -(2n ** 15n), max: 2n ** 15n - 1n },
  integer: { min: -(2n ** 31n), max: 2n ** 31n - 1n },
  bigint: { min: -(2n ** 63n), max: 2n ** 63n - 1n }
};

/** `"schema"."name"`. */
export function qualifiedSequence(sequence: OwnedSequence): string {
  return `${quoteDouble(sequence.schema)}.${quoteDouble(sequence.name)}`;
}

/**
 * `CREATE SEQUENCE IF NOT EXISTS` with every option that differs from what the server would pick on
 * its own, so a plain sequence stays a one-liner and `START 5000 INCREMENT 10` survives a restore.
 */
export function buildCreateSequenceSql(sequence: OwnedSequence, def: SequenceDefinition): string {
  const limits = TYPE_LIMITS[def.dataType] ?? TYPE_LIMITS.bigint;
  const isAscending = def.increment > 0n;
  const defaultMin = isAscending ? 1n : limits.min;
  const defaultMax = isAscending ? limits.max : -1n;
  const defaultStart = isAscending ? def.minValue : def.maxValue;

  const options = [`AS ${def.dataType}`];
  if (def.increment !== 1n) options.push(`INCREMENT BY ${def.increment}`);
  if (def.minValue !== defaultMin) options.push(`MINVALUE ${def.minValue}`);
  if (def.maxValue !== defaultMax) options.push(`MAXVALUE ${def.maxValue}`);
  if (def.start !== defaultStart) options.push(`START WITH ${def.start}`);
  if (def.cache !== 1n) options.push(`CACHE ${def.cache}`);
  if (def.cycle) options.push('CYCLE');
  return `CREATE SEQUENCE IF NOT EXISTS ${qualifiedSequence(sequence)} ${options.join(' ')};`;
}

/** `ALTER SEQUENCE … OWNED BY table.column`: the link `CREATE SEQUENCE` cannot make before the table exists. */
export function buildOwnedBySql(
  sequence: OwnedSequence,
  schema: string,
  table: string,
  column: string
): string {
  return `ALTER SEQUENCE ${qualifiedSequence(sequence)} OWNED BY ${quoteDouble(schema)}.${quoteDouble(table)}.${quoteDouble(column)};`;
}

/** A sequence's options from the catalog, or undefined when it cannot be read. */
async function readSequenceDefinition(
  adapter: DatabaseAdapter,
  database: string,
  sequence: OwnedSequence
): Promise<SequenceDefinition | undefined> {
  try {
    const res = await adapter.query<{
      data_type: string;
      start: string;
      increment: string;
      min_value: string;
      max_value: string;
      cache: string;
      cycle: boolean;
    }>(
      `SELECT pg_catalog.format_type(s.seqtypid, NULL) AS data_type,
              s.seqstart::text AS start,
              s.seqincrement::text AS increment,
              s.seqmin::text AS min_value,
              s.seqmax::text AS max_value,
              s.seqcache::text AS cache,
              s.seqcycle AS cycle
         FROM pg_catalog.pg_sequence s
         JOIN pg_catalog.pg_class c ON c.oid = s.seqrelid
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2`,
      [sequence.schema, sequence.name],
      database
    );
    const row = res.rows[0];
    if (!row) return undefined;
    return {
      dataType: row.data_type,
      start: BigInt(row.start),
      increment: BigInt(row.increment),
      minValue: BigInt(row.min_value),
      maxValue: BigInt(row.max_value),
      cache: BigInt(row.cache),
      cycle: row.cycle
    };
  } catch (err) {
    sequenceLog.warn('Could not read sequence options; exporting the sequence with defaults', {
      error: errorMessage(err)
    });
    return undefined;
  }
}

/**
 * Column name → the sequence it owns, for the columns of a table that use one through a
 * `nextval` default (`serial`, or a sequence made `OWNED BY` the column). Identity columns are
 * not listed: they carry their own sequence. Empty when the catalog cannot be read.
 */
export async function loadOwnedSequences(
  adapter: DatabaseAdapter,
  database: string,
  schema: string,
  table: string
): Promise<Map<string, OwnedSequence>> {
  const owned = new Map<string, OwnedSequence>();
  try {
    const res = await adapter.query<{
      column_name: string;
      sequence_schema: string;
      sequence_name: string;
    }>(
      `SELECT a.attname AS column_name, sn.nspname AS sequence_schema, s.relname AS sequence_name
         FROM pg_catalog.pg_depend d
         JOIN pg_catalog.pg_class s ON s.oid = d.objid AND s.relkind = 'S'
         JOIN pg_catalog.pg_namespace sn ON sn.oid = s.relnamespace
         JOIN pg_catalog.pg_class t ON t.oid = d.refobjid
         JOIN pg_catalog.pg_namespace tn ON tn.oid = t.relnamespace
         JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
        WHERE d.classid = 'pg_catalog.pg_class'::regclass
          AND d.refclassid = 'pg_catalog.pg_class'::regclass
          AND d.deptype = 'a'
          AND tn.nspname = $1 AND t.relname = $2`,
      [schema, table],
      database
    );
    for (const row of res.rows) {
      owned.set(row.column_name, { schema: row.sequence_schema, name: row.sequence_name });
    }
  } catch (err) {
    sequenceLog.warn('Could not read sequence ownership; serial columns are written as SERIAL', {
      error: errorMessage(err)
    });
  }
  return owned;
}

/** `CREATE SEQUENCE` for the dump or a live PostgreSQL target, with the source's options. */
export const postgresSequenceDdl: ExportDialectStrategy['sequenceDdl'] = async (
  source,
  database,
  sequence
) => {
  const def = await readSequenceDefinition(source, database, sequence);
  if (!def) return commonStrategy.sequenceDdl(source, database, sequence);
  return { sql: buildCreateSequenceSql(sequence, def) };
};
