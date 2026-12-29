import type { ColumnDefinition } from '@shared/types/query.types';
import { isMysqlSpatialType } from './mysqlValues';

export const quoteIdent = (name: string) => `\`${name.replace(/`/g, '``')}\``;

const CONTROL_ESCAPES: Record<string, string> = { '\0': '\\0', '\n': '\\n', '\r': '\\r' };

export const quoteText = (text: string) =>
  `'${text
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "''")
    .replace(/[\0\n\r]/g, c => CONTROL_ESCAPES[c])}'`;

interface ColumnType {
  /** The type's name in upper case, with `ZEROFILL` or `COMPRESSED` behind it when the column has that. */
  type: string;
  length?: string;
  unsigned: boolean;
}

/**
 * A column type of the catalog (`int(6) unsigned zerofill`, `enum('a)','x unsigned')`) in the parts the editor has fields for.
 * The values of an ENUM are kept as they are written.
 */
export function parseMysqlColumnType(raw: string): ColumnType {
  const match = raw
    .trim()
    .match(
      /^([a-z][a-z0-9_ ]*?)\s*(?:\((.*)\))?((?:\s+(?:unsigned|signed|zerofill|compressed|\/\*M?!\d+ compressed\*\/))*)$/is
    );
  if (!match) return { type: raw.trim().toUpperCase(), unsigned: false };
  const [, name, length, modifiers] = match;
  const kept = ['ZEROFILL', 'COMPRESSED'].filter(word => modifiers.toUpperCase().includes(word));
  return {
    type: [name.toUpperCase(), ...kept].join(' '),
    length: length?.trim() || undefined,
    unsigned: /\bunsigned\b/i.test(modifiers)
  };
}

/** The type without `ZEROFILL` and `COMPRESSED`: what decides which lengths and options a column takes. */
export const baseTypeName = (type: string) =>
  type.replace(/\s+(?:ZEROFILL|COMPRESSED)\b/gi, '').toUpperCase();

function readType(col: Pick<ColumnDefinition, 'type' | 'length' | 'unsigned'>) {
  const parsed = parseMysqlColumnType(col.type);
  const [name, ...modifiers] = parsed.type.split(/ (?=(?:ZEROFILL|COMPRESSED)\b)/);
  const length = col.length || parsed.length;
  const words = [
    length ? `${name}(${length})` : name,
    ...((col.unsigned ?? parsed.unsigned) ? ['UNSIGNED'] : []),
    ...modifiers
  ];
  return { name, length, sql: words.join(' ') };
}

const COLLATED_TYPE = /^(?:(?:VAR)?CHAR|(?:TINY|MEDIUM|LONG)?TEXT|ENUM|SET)$/;

/** Numbers that are the same as a number and as a text: `007` in a text column is not `7`. */
const PLAIN_NUMBER = /^(?!-0(?:\.0+)?$)-?(?:0|[1-9]\d{0,29})(?:\.\d{1,30})?$/;
const QUOTED_LITERAL = /^'(?:[^'\\]|''|\\.)*'$/s;
const KEYWORD_DEFAULT =
  /^(?:NULL|TRUE|FALSE|(?:CURRENT_TIMESTAMP(?:\(\d*\))?|NOW\(\d*\))(?:\s+ON\s+UPDATE\s.+)?)$/i;

export const isPlainNumber = (value: string) => PLAIN_NUMBER.test(value);
export const isQuotedLiteral = (value: string) => QUOTED_LITERAL.test(value);
export const isBitLiteral = (value: string) => /^b'[01]*'$/i.test(value);

/** The default as SQL: an expression or a quoted literal stays as typed, anything else is a value and is quoted. */
export function mysqlDefaultSql(value: string, type: string): string {
  // MySQL takes these two only as an expression.
  if (/^CURRENT_(?:DATE|TIME)(?:\(\d*\))?$/i.test(value)) return `(${value})`;
  const typeName = readType({ type }).name;
  // A bare number is a position in the list of an ENUM and a set of bits in a SET, and MySQL refuses it for a text.
  const isText = COLLATED_TYPE.test(typeName);
  if (isText && (isPlainNumber(value) || /^(?:TRUE|FALSE)$/i.test(value))) return quoteText(value);
  const isSql =
    KEYWORD_DEFAULT.test(value) ||
    isPlainNumber(value) ||
    isQuotedLiteral(value) ||
    (value.startsWith('(') && value.endsWith(')')) ||
    (typeName === 'BIT' && isBitLiteral(value)) ||
    (/^(?:VAR)?BINARY$/.test(typeName) && /^0x[0-9a-f]+$/i.test(value));
  return isSql ? value : quoteText(value);
}

/** `CURRENT_TIMESTAMP` with the precision of its column, which the user may just have changed. Anything else as it is. */
const withPrecision = (value: string, length?: string) =>
  /^CURRENT_TIMESTAMP(?:\(\d*\))?$/i.test(value)
    ? `CURRENT_TIMESTAMP${length ? `(${length})` : ''}`
    : value;

const TIME_STAMPED_TYPE = /^(?:DATETIME|TIMESTAMP)$/;

function defaultSql(value: string, col: ColumnDefinition, typeName: string, length?: string) {
  const isTimeStamped = TIME_STAMPED_TYPE.test(typeName);
  return ` DEFAULT ${mysqlDefaultSql(isTimeStamped ? withPrecision(value, length) : value, col.type)}`;
}

function onUpdateSql(col: ColumnDefinition, typeName: string, length?: string): string {
  if (!col.onUpdate || !TIME_STAMPED_TYPE.test(typeName)) return '';
  if (/\bON\s+UPDATE\b/i.test(col.defaultValue ?? '')) return '';
  return ` ON UPDATE ${withPrecision(col.onUpdate, length)}`;
}

function generatedSql(col: ColumnDefinition, isMariaDB: boolean): string {
  const expression = col.generationExpression ?? '';
  // The period columns of a system-versioned table (MariaDB).
  if (isPeriodColumn(col)) return ` GENERATED ALWAYS AS ${expression}`;
  const notNull = !col.nullable && !isMariaDB ? ' NOT NULL' : '';
  return ` GENERATED ALWAYS AS (${expression}) ${col.generationType || 'VIRTUAL'}${notNull}`;
}

export const isPeriodColumn = (col: ColumnDefinition, edge = '(?:START|END)') =>
  !!col.isGenerated && new RegExp(`^ROW ${edge}$`, 'i').test(col.generationExpression ?? '');

/** A column as `CREATE TABLE`, `ADD`, `MODIFY` and `CHANGE COLUMN` take it. */
export function columnSql(col: ColumnDefinition, isMariaDB: boolean): string {
  const { name: typeName, length, sql: type } = readType(col);
  let sql = `${quoteIdent(col.name)} ${type}`;
  if (!isMariaDB && isMysqlSpatialType(typeName) && Number.isFinite(col.srid)) {
    sql += ` SRID ${col.srid}`;
  }
  if (col.collation && COLLATED_TYPE.test(typeName)) sql += ` COLLATE ${col.collation}`;

  if (col.isGenerated && col.generationExpression) {
    sql += generatedSql(col, isMariaDB);
  } else {
    sql += col.nullable ? ' NULL' : ' NOT NULL';
    if (col.defaultValue) sql += defaultSql(col.defaultValue, col, typeName, length);
    if (col.isAutoIncrement) sql += ' AUTO_INCREMENT';
    sql += onUpdateSql(col, typeName, length);
  }
  if (col.comment) sql += ` COMMENT ${quoteText(col.comment)}`;
  // Last: MariaDB takes the CHECK of a column only at its end.
  if (col.attributes) sql += ` ${col.attributes}`;
  return sql;
}
