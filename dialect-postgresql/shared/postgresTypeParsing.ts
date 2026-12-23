// Postgres's format_type() — used both by the frontend when loading an existing column for
// editing and by the backend adapter when diffing old vs. new column state on save — reports
// types in its own catalog spelling, which frequently differs from the short, common name this
// app's type picker offers (e.g. "character varying" vs "VARCHAR"), and embeds the length/
// precision differently depending on the type family. Comparing either side against the other
// without first normalizing through these two functions produces a spurious "type changed" diff
// for a column nobody touched — see the call sites in TableEditor.tsx and
// PostgreSQLAdapter.table.ts for what that looked like when it went wrong.

/**
 * Splits a format_type() string into its base type, length/precision, and array-ness, handling
 * every shape Postgres actually produces for the types this app recognizes:
 *  - a trailing "[]" for an array column, e.g. "text[]", "character varying(50)[]" — always the
 *    very last thing in the string, stripped first before any of the shapes below are matched
 *  - trailing "(...)": "character varying(50)", "numeric(10,2)", "bit varying(10)"
 *  - no parens at all: "character varying", "numeric", "double precision"
 *  - precision embedded BEFORE a "with/without time zone" suffix, not at the end:
 *    "timestamp(3) without time zone", "time(3) with time zone"
 * Field-qualified INTERVAL spellings ("interval hour to second") aren't split further — they
 * come back as one opaque base type, which is the same safe fallback the app already uses for
 * genuinely unrecognized/custom types.
 */
export function parsePostgresFormatType(formatType: string): {
  baseType: string;
  length?: string;
  isArray?: boolean;
} {
  let trimmed = formatType.trim();
  const isArray = trimmed.endsWith('[]') || undefined;
  if (isArray) trimmed = trimmed.slice(0, -2).trim();

  const zoneSuffixes = [' without time zone', ' with time zone'];
  for (const suffix of zoneSuffixes) {
    if (trimmed.toLowerCase().endsWith(suffix)) {
      const head = trimmed.slice(0, trimmed.length - suffix.length);
      const withPrecision = head.match(/^(.*?)\((\d+)\)$/);
      if (withPrecision) {
        return {
          baseType: `${withPrecision[1].trim().toUpperCase()}${suffix.toUpperCase()}`,
          length: withPrecision[2],
          isArray
        };
      }
      return { baseType: `${head.trim().toUpperCase()}${suffix.toUpperCase()}`, isArray };
    }
  }

  const trailing = trimmed.match(/^(.*?)\(([^)]+)\)\s*$/);
  if (trailing) {
    return { baseType: trailing[1].trim().toUpperCase(), length: trailing[2].trim(), isArray };
  }

  return { baseType: trimmed.toUpperCase(), isArray };
}

// The catalog spellings format_type() returns that diverge from this app's short dropdown name.
// Anything not listed here (DOUBLE PRECISION, NUMERIC, BOOLEAN, UUID, ...) already matches
// verbatim and needs no alias.
const PG_TYPE_ALIASES: Record<string, string> = {
  'CHARACTER VARYING': 'VARCHAR',
  CHARACTER: 'CHAR',
  'TIMESTAMP WITHOUT TIME ZONE': 'TIMESTAMP',
  'TIMESTAMP WITH TIME ZONE': 'TIMESTAMPTZ',
  'TIME WITHOUT TIME ZONE': 'TIME',
  'TIME WITH TIME ZONE': 'TIMETZ'
};

/** Maps a parsed base type to the app's canonical short name, if it has one. */
export function canonicalizePostgresType(baseType: string): string {
  return PG_TYPE_ALIASES[baseType] ?? baseType;
}

/**
 * Normalizes an `information_schema.columns.data_type` string to the app's canonical short
 * type name. Postgres reports builtins there in SQL-standard spelling — "character varying",
 * "timestamp without time zone", "double precision" — which diverges from both `format_type()`
 * and this app's type-picker names; without this the results grid header and the cell-editor's
 * `type.includes('VARCHAR')` check disagree with the table editor for the same column.
 * Builtins only — pass an enum/composite/domain `udt_name` through unchanged.
 */
export function canonicalizePostgresDataType(dataType: string): string {
  return canonicalizePostgresType(parsePostgresFormatType(dataType).baseType);
}
