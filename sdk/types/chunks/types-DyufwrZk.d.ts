import { DialectId } from '@shared/types/connection.types';

type SqlFunctionCategory = 'aggregate' | 'window' | 'string' | 'numeric' | 'datetime' | 'json' | 'array' | 'conditional' | 'conversion' | 'system';
interface SqlFunctionDef {
    /** Canonical upper-case name. */
    name: string;
    /** Placeholder names, in call order. Empty for niladic functions. */
    params: string[];
    category: SqlFunctionCategory;
    /** One-line description shown in the completion detail/documentation. */
    doc: string;
    /**
     * Overrides the generated snippet where the call syntax isn't a plain
     * comma-separated list — CAST(x AS type), EXTRACT(field FROM src), window
     * functions needing an OVER clause.
     */
    snippet?: string;
}
/** Terse constructor for a function definition. */
declare const fn: (name: string, params: string[], category: SqlFunctionCategory, doc: string, snippet?: string) => SqlFunctionDef;
/**
 * One dialect's complete autocomplete surface. `COMMON_KEYWORDS` and
 * `COMMON_AUTOCOMPLETE_PHRASES` are added by the registry — a catalog only lists what is
 * genuinely its own. `functions` already has the shared ANSI groups spread in (with any
 * dialect-specific entry placed later so it wins the de-dupe by name).
 */
interface DialectKeywordCatalog {
    readonly dialect: DialectId;
    /** Reserved words beyond the common set. */
    keywords: string[];
    /** Data types offered alongside keywords, mainly for DDL. */
    types: string[];
    /** Multi-word autocomplete phrases specific to this dialect. */
    phrases: string[];
    /** Every function this dialect exposes (ANSI groups + dialect-specific). */
    functions: SqlFunctionDef[];
}

export { fn as f };
export type { DialectKeywordCatalog as D, SqlFunctionDef as S };
