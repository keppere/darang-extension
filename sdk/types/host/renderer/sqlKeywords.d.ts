import { S as SqlFunctionDef } from '../../chunks/types-DyufwrZk.js';
export { D as DialectKeywordCatalog, f as fn } from '../../chunks/types-DyufwrZk.js';
import '@shared/types/connection.types';

/** Aggregates every supported engine implements identically. */
declare const ANSI_AGGREGATES: SqlFunctionDef[];
/** Window functions — current releases of every server dialect, and file engines 3.25+, support these. */
declare const ANSI_WINDOW: SqlFunctionDef[];
/** Scalar functions with the same name and meaning across all four dialects. */
declare const ANSI_SCALAR: SqlFunctionDef[];

/** Human-readable call signature, e.g. `JSON_EXTRACT(json_doc, path)`. */
declare function formatFunctionSignature(def: SqlFunctionDef): string;
/** Monaco snippet body that drops the caret into the first argument. */
declare function buildFunctionSnippet(def: SqlFunctionDef): string;

export { ANSI_AGGREGATES, ANSI_SCALAR, ANSI_WINDOW, SqlFunctionDef, buildFunctionSnippet, formatFunctionSignature };
