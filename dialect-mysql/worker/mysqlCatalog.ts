import {
  isBitLiteral,
  isPlainNumber,
  isQuotedLiteral,
  mysqlDefaultSql,
  quoteText
} from '@ext/dialect-mysql/shared/mysqlColumnDdl';

// How `information_schema` writes a column, turned into what the table editor and its SQL builder read back without a loss.

const TIMESTAMP_DEFAULT = /^CURRENT_TIMESTAMP(?:\(\d*\))?$/i;
const LITERAL_ESCAPES: Record<string, string> = {
  '0': '\0',
  n: '\n',
  r: '\r',
  t: '\t',
  b: '\b',
  Z: '\x1a'
};

/** MySQL writes its expressions with every quote and backslash escaped once more: `_utf8mb4\'a\'`. */
export const readMysqlExpression = (expression: string) => expression.replace(/\\(.)/gs, '$1');

const literalText = (literal: string) =>
  literal
    .slice(1, -1)
    .replace(/''|\\(.)/gs, (_, escaped?: string) =>
      escaped === undefined ? "'" : (LITERAL_ESCAPES[escaped] ?? escaped)
    );

/** A text as the Default field shows it: bare, or quoted where the bare text would be read as something else. */
function textDefault(text: string, type: string): string {
  // eslint-disable-next-line no-control-regex -- a control character does not survive a one-line input
  const isSafeBare = text !== '' && !/[\x00-\x1f]/.test(text);
  const isReadAsText = isPlainNumber(text) || mysqlDefaultSql(text, type) === quoteText(text);
  return isSafeBare && isReadAsText ? text : quoteText(text);
}

interface CatalogDefault {
  type: string;
  defaultValue: string | null;
  extra: string;
}

export function readColumnDefault(
  { type, defaultValue, extra }: CatalogDefault,
  isMariaDB: boolean
): string | undefined {
  if (defaultValue === null || defaultValue === undefined) return undefined;
  const isTimestamp = /^(?:datetime|timestamp)/i.test(type) && TIMESTAMP_DEFAULT.test(defaultValue);
  const isBit = /^bit\b/i.test(type) && isBitLiteral(defaultValue);
  if (isTimestamp || isBit) return defaultValue;

  if (isMariaDB) {
    if (defaultValue === 'NULL') return undefined;
    if (isQuotedLiteral(defaultValue)) return textDefault(literalText(defaultValue), type);
    return isPlainNumber(defaultValue) ? defaultValue : `(${defaultValue})`;
  }
  if (/\bDEFAULT_GENERATED\b/i.test(extra)) return `(${readMysqlExpression(defaultValue)})`;
  // The catalog gives the bytes of a binary default as a hexadecimal literal.
  if (/^(?:var)?binary\b/i.test(type) && /^0x[0-9a-f]+$/i.test(defaultValue)) return defaultValue;
  return textDefault(defaultValue, type);
}

/** The options of a column that the editor has no field for, as SQL. */
export function readColumnAttributes(extra: string, columnCheck?: string): string | undefined {
  const attributes = [
    ...['INVISIBLE', 'WITHOUT SYSTEM VERSIONING'].filter(option =>
      new RegExp(`\\b${option}\\b`, 'i').test(extra)
    ),
    ...(columnCheck ? [`CHECK (${columnCheck})`] : [])
  ];
  return attributes.join(' ') || undefined;
}

export const readOnUpdate = (extra: string): string | undefined =>
  extra.match(/\bon update (\S+)/i)?.[1];

/** The parser of each FULLTEXT index, by index name. Only `SHOW CREATE TABLE` has it. */
export function readFulltextParsers(createTable: string): Map<string, string> {
  // A comment of an index can say anything.
  const withoutTexts = createTable.replace(/`(?:[^`]|``)*`|'(?:[^'\\]|''|\\.)*'/gs, token =>
    token.startsWith("'") ? "''" : token
  );
  const lines = withoutTexts.matchAll(
    /^\s*FULLTEXT KEY [`"](.+?)[`"] \(.*WITH PARSER [`"]([^`"]+)[`"]/gm
  );
  return new Map([...lines].map(([, index, parser]) => [index.replace(/``/g, '`'), parser]));
}
