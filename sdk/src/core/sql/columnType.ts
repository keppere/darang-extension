export function parseColumnType(fullType: string): {
  type: string;
  length?: string;
  unsigned?: boolean;
  isArray?: boolean;
} {
  const clean = fullType.trim();
  const unsigned = /\bunsigned\b/i.test(clean);
  const basePart = clean.replace(/\bunsigned\b/i, '').trim();

  // Postgres's format_type() reports multi-word base types verbatim — "character
  // varying", "double precision", "timestamp without time zone" — so the base type
  // can't be assumed to be a single identifier word. Only a trailing "(...)" (length
  // or precision, e.g. "character varying(255)", "numeric(10,2)") is treated as the
  // length; everything before it is the type, spaces and all.
  const match = basePart.match(/^(.*?)\(([^)]+)\)\s*$/);
  if (match) {
    const baseType = match[1].trim().toUpperCase();
    const length = match[2].trim();
    return { type: baseType, length, unsigned };
  }

  return { type: basePart.toUpperCase(), unsigned };
}
