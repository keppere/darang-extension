import type { ColumnDefinition } from '@shared/types/query.types';
import { parsePostgresFormatType, canonicalizePostgresType } from './postgresTypeParsing';

export const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
export const quoteText = (text: string) => `'${text.replace(/'/g, "''")}'`;

// Built-in types, written in upper case. Anything else is a type the user created (an enum, composite, domain
// or range), whose name keeps its case. Multi-word spellings are matched as a whole.
const PG_BUILTIN_TYPES = new Set([
  'SMALLINT',
  'INTEGER',
  'INT',
  'BIGINT',
  'SMALLSERIAL',
  'SERIAL',
  'BIGSERIAL',
  'NUMERIC',
  'DECIMAL',
  'REAL',
  'DOUBLE PRECISION',
  'MONEY',
  'FLOAT',
  'VARCHAR',
  'CHARACTER VARYING',
  'CHAR',
  'CHARACTER',
  'TEXT',
  'NAME',
  'DATE',
  'TIME',
  'TIMETZ',
  'TIMESTAMP',
  'TIMESTAMPTZ',
  'INTERVAL',
  'TIME WITHOUT TIME ZONE',
  'TIME WITH TIME ZONE',
  'TIMESTAMP WITHOUT TIME ZONE',
  'TIMESTAMP WITH TIME ZONE',
  'BOOLEAN',
  'BOOL',
  'JSON',
  'JSONB',
  'BYTEA',
  'BIT',
  'BIT VARYING',
  'VARBIT',
  'UUID',
  'INET',
  'CIDR',
  'MACADDR',
  'MACADDR8',
  'XML',
  'OID',
  'PG_LSN',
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
  'POINT',
  'LINE',
  'LSEG',
  'BOX',
  'PATH',
  'POLYGON',
  'CIRCLE',
  'TSVECTOR',
  'TSQUERY',
  // internal / alias spellings the catalog also surfaces
  'INT2',
  'INT4',
  'INT8',
  'FLOAT4',
  'FLOAT8',
  'BPCHAR'
]);

const TYPE_SYNONYMS: Record<string, string> = {
  INT: 'INTEGER',
  INT4: 'INTEGER',
  INT2: 'SMALLINT',
  INT8: 'BIGINT',
  BOOL: 'BOOLEAN',
  DECIMAL: 'NUMERIC',
  FLOAT4: 'REAL',
  FLOAT8: 'DOUBLE PRECISION',
  VARBIT: 'BIT VARYING',
  BPCHAR: 'CHAR'
};

const INTEGER_TYPES = new Set([
  'INT2',
  'INT4',
  'INT8',
  'INT',
  'INTEGER',
  'SMALLINT',
  'BIGINT',
  'SERIAL',
  'BIGSERIAL',
  'SMALLSERIAL'
]);

const SERIAL_OF: Record<string, string> = {
  INT2: 'SMALLSERIAL',
  INT4: 'SERIAL',
  INT8: 'BIGSERIAL',
  INT: 'SERIAL',
  INTEGER: 'SERIAL',
  BIGINT: 'BIGSERIAL',
  SMALLINT: 'SMALLSERIAL'
};

/** A type name that is valid SQL as it stands: lower case or quoted, with or without its schema. */
const TYPE_REFERENCE =
  /^(?:[a-z_][a-z0-9_$]*|"(?:[^"]|"")+")(?:\.(?:[a-z_][a-z0-9_$]*|"(?:[^"]|"")+"))?$/;

interface ColumnType {
  /** The type's name as SQL, without length or `[]`. */
  name: string;
  isBuiltin: boolean;
  length?: string;
  isArray: boolean;
}

type TypedColumn = Pick<ColumnDefinition, 'type' | 'length' | 'isArray'>;

/** A column's type, from the editor (`VARCHAR` and a length) or the catalog (`character varying(50)[]`). */
function readColumnType(col: TypedColumn): ColumnType {
  const parsed = parsePostgresFormatType(col.type);
  const isBuiltin =
    PG_BUILTIN_TYPES.has(parsed.baseType) || parsed.baseType.startsWith('INTERVAL ');
  const bareName = col.type
    .trim()
    .replace(/\[\]$/, '')
    .replace(/\s*\([^)]*\)\s*$/, '');
  const customName = TYPE_REFERENCE.test(bareName) ? bareName : quoteIdent(bareName);
  const length = col.length || parsed.length;
  return {
    name: isBuiltin ? canonicalizePostgresType(parsed.baseType) : customName,
    isBuiltin,
    length: length && !INTEGER_TYPES.has(parsed.baseType) ? length : undefined,
    isArray: !!(col.isArray || parsed.isArray)
  };
}

function typeSql(type: ColumnType): string {
  return `${type.name}${type.length ? `(${type.length})` : ''}${type.isArray ? '[]' : ''}`;
}

/** The type with one spelling per meaning, so `int4` and `INTEGER` compare equal. */
function comparableType(type: ColumnType): string {
  const name = type.isBuiltin
    ? (TYPE_SYNONYMS[type.name] ?? type.name)
    : type.name.replace(/"((?:[^"]|"")+)"/g, '$1');
  return typeSql({ ...type, name, length: type.length?.replace(/\s+/g, '') });
}

const STRING_TYPES = ['VARCHAR', 'CHAR', 'TEXT', 'NAME'];

/** Built-in types that a column changes between without `USING` (the assignment casts of `pg_cast`). */
const ASSIGNABLE: { from: string[]; to: string[] }[] = [
  {
    from: ['SMALLINT', 'INTEGER', 'BIGINT', 'NUMERIC', 'REAL', 'DOUBLE PRECISION', 'FLOAT'],
    to: ['SMALLINT', 'INTEGER', 'BIGINT', 'NUMERIC', 'REAL', 'DOUBLE PRECISION', 'FLOAT']
  },
  { from: ['INTEGER', 'BIGINT', 'NUMERIC'], to: ['MONEY'] },
  { from: ['MONEY'], to: ['NUMERIC'] },
  { from: ['SMALLINT', 'INTEGER', 'BIGINT'], to: ['OID'] },
  { from: ['OID'], to: ['INTEGER', 'BIGINT'] },
  { from: ['DATE'], to: ['TIMESTAMP', 'TIMESTAMPTZ'] },
  { from: ['TIMESTAMP'], to: ['DATE', 'TIME', 'TIMESTAMPTZ'] },
  { from: ['TIMESTAMPTZ'], to: ['DATE', 'TIME', 'TIMETZ', 'TIMESTAMP'] },
  { from: ['TIME'], to: ['TIMETZ', 'INTERVAL'] },
  { from: ['TIMETZ', 'INTERVAL'], to: ['TIME'] },
  { from: ['JSON', 'JSONB'], to: ['JSON', 'JSONB'] },
  { from: ['INET', 'CIDR'], to: ['INET', 'CIDR'] },
  { from: ['MACADDR', 'MACADDR8'], to: ['MACADDR', 'MACADDR8'] },
  { from: ['BIT', 'BIT VARYING'], to: ['BIT', 'BIT VARYING'] },
  { from: ['BOX', 'PATH'], to: ['POLYGON'] },
  { from: ['POLYGON'], to: ['PATH'] },
  { from: ['POINT'], to: ['BOX'] }
];

/**
 * Whether PostgreSQL converts the column by itself. Where it does, `USING` must stay out: an explicit cast
 * cuts a value that is too long, and the automatic one refuses it.
 */
function convertsAutomatically(from: ColumnType, to: ColumnType): boolean {
  const comparable = (t: ColumnType) => comparableType({ ...t, length: undefined, isArray: false });
  const isToText = STRING_TYPES.includes(comparable(to));
  if (!to.isArray && isToText) return true;
  if (from.isArray !== to.isArray) return false;
  if (comparable(from) === comparable(to) || isToText) return true;
  return ASSIGNABLE.some(
    group => group.from.includes(comparable(from)) && group.to.includes(comparable(to))
  );
}

/** The `ALTER COLUMN` clauses that turn a column of type `from` into `to`; none when the type is the same. */
export function columnTypeChange(
  name: string,
  from: TypedColumn,
  to: TypedColumn
): { sql: string; isExplicitCast: boolean } | undefined {
  const oldType = readColumnType(from);
  const newType = readColumnType(to);
  if (comparableType(oldType) === comparableType(newType)) return undefined;
  const target = typeSql(newType);
  const isExplicitCast = !convertsAutomatically(oldType, newType);
  const using = isExplicitCast ? ` USING ${quoteIdent(name)}::${target}` : '';
  return { sql: `ALTER COLUMN ${quoteIdent(name)} TYPE ${target}${using}`, isExplicitCast };
}

/** `'text'`, or `'text'::type`: the user wrote the literal, quotes included. */
const QUOTED_LITERAL = /^'(?:[^']|'')*'(?:::.+)?$/;
const TIME_EXPRESSION =
  /^(?:(?:CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|LOCALTIMESTAMP|LOCALTIME)\b|NOW\()/i;
const NUMBER = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
const FUNCTION_CALL = /^[a-z_][\w.]*\(.*\)(?:::.+)?$/i;

/**
 * A default as SQL: an expression stays as typed, anything else is a value and is quoted. A text column takes
 * numbers, booleans and function calls as text: `DEFAULT 0` on a varchar is a type error, `DEFAULT '0'` is what was meant.
 */
export function defaultSql(value: string, col: TypedColumn): string {
  const type = readColumnType(col);
  const name = TYPE_SYNONYMS[type.name] ?? type.name;
  const isText = !type.isArray && (STRING_TYPES.includes(name) || /^citext$/i.test(col.type));
  const isExpression =
    /^NULL$/i.test(value) ||
    TIME_EXPRESSION.test(value) ||
    QUOTED_LITERAL.test(value) ||
    (value.startsWith('(') && value.endsWith(')')) ||
    (!isText &&
      (/^(?:TRUE|FALSE)$/i.test(value) || NUMBER.test(value) || FUNCTION_CALL.test(value)));
  return isExpression ? value : quoteText(value);
}

/** A column as `CREATE TABLE` and `ADD COLUMN` take it. */
export function columnSql(col: ColumnDefinition): string {
  const type = readColumnType(col);
  // An identity column keeps its base type; only a plain auto-increment one is a serial.
  const serial = col.isAutoIncrement && !col.identity ? SERIAL_OF[type.name] : undefined;
  const head = `${quoteIdent(col.name)} ${typeSql({ ...type, name: serial ?? type.name })}`;

  if (col.isGenerated && col.generationExpression) {
    const kind = col.generationType === 'VIRTUAL' ? 'VIRTUAL' : 'STORED';
    return `${head} GENERATED ALWAYS AS (${col.generationExpression}) ${kind}`;
  }
  const unique = col.isUnique && !col.isPrimaryKey ? ' UNIQUE' : '';
  if (col.identity) return `${head} GENERATED ${col.identity} AS IDENTITY${unique}`;

  // A serial type means NOT NULL and its own nextval() default. An explicit NULL conflicts with it.
  const isSerial = !!serial || Object.values(SERIAL_OF).includes(type.name);
  const nullability = col.nullable && !isSerial ? ' NULL' : ' NOT NULL';
  const isSerialDefault = isSerial && /^nextval\(/i.test(col.defaultValue?.trim() ?? '');
  const defaultClause =
    col.defaultValue && !isSerialDefault ? ` DEFAULT ${defaultSql(col.defaultValue, col)}` : '';
  return `${head}${nullability}${defaultClause}${unique}`;
}
