// Small text helpers shared by the PostgreSQL mirror's builders.

import type { TableRef } from '@host/main/backup';

/** `"schema"."table"`. */
export function pgQualified(ref: TableRef, q: (n: string) => string): string {
  return ref.schema ? `${q(ref.schema)}.${q(ref.table)}` : q(ref.table);
}

/** A string literal. Both mirror sessions run with `standard_conforming_strings = on`, so only the quote is special. */
export function pgLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** `"name"`: PostgreSQL's identifier quoting (the adapter's `quoteIdentifier` does the same). */
export function pgIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}
