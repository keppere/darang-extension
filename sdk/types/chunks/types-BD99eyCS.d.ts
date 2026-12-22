import { DialectId } from '@shared/types/connection.types';
import { TableInfo, ColumnInfo } from '@shared/types/query.types';

interface TableSchema {
    table: TableInfo;
    columns: ColumnInfo[];
}

/** One entry of the flattened, multi-schema-merged table list the engine traverses. */
type SchemaEntry = TableSchema & {
    schemaName?: string;
};
/** The connection/database coordinates every provider call runs against, pre-parsed out of
 *  the `database` argument (which may be a `physicalDb::schema` compound for Postgres). */
interface DialectRuntimeContext {
    connectionId: string;
    /** Physical database, with any `::schema` suffix already stripped. */
    dbName: string;
    /** Active schema for multi-schema dialects (Postgres/SQL Server); undefined otherwise. */
    activeSchema?: string;
}
/**
 * The genuinely dialect-specific slice of autocomplete behaviour. Everything else the engine
 * needs (multi-schema topology, keyword/function lists) already routes through
 * `getSchemaCapabilities` / `getKeywordsForDialect`, keyed by `dialect` — so a strategy only
 * has to describe how this dialect models ENUM columns.
 */
interface CompletionDialectStrategy {
    readonly dialect: DialectId;
    /**
     * Resolves the allowed values of an ENUM-typed column, or null when the column isn't an
     * enum. Some dialects read them straight out of the inline `enum('a','b','c')` column type;
     * Postgres looks the referenced type name up in the schema store's enum-type cache (which
     * `prewarmCaches` must have populated first); dialects without a user-enum concept always
     * return null.
     */
    resolveEnumValues(col: ColumnInfo, ctx: DialectRuntimeContext): string[] | null;
    /**
     * Warms any async schema-store cache `resolveEnumValues` depends on, for every schema the
     * current query touches. A no-op for dialects whose enum values live inline in the column
     * type string.
     */
    prewarmCaches(ctx: DialectRuntimeContext, schemasInPlay: SchemaEntry[]): Promise<void>;
}

export type { CompletionDialectStrategy as C, DialectRuntimeContext as D, SchemaEntry as S, TableSchema as T };
