import { ColumnInfo, EnumTypeInfo } from '@shared/types/query.types';
export { C as CompletionDialectStrategy, D as DialectRuntimeContext, S as SchemaEntry } from '../../chunks/types-Ba9nuIxV.js';
export { T as TableSchema } from '../../chunks/schema.queries-CG57mtBQ.js';
import '@shared/types/connection.types';

/** Prewarm step for dialects whose enum values are already inline in the column type. */
declare const noopPrewarm: () => Promise<void>;
/** Enum resolver for dialects with no user-defined enum concept at all. */
declare const noEnumValues: () => string[] | null;

/**
 * Parse ENUM values from an inline column type like `enum('a','b','c')`.
 * Returns null for any other type string.
 *
 * Splitting is quote-aware: a comma inside a quoted label (`enum('a,b','c')`) does not split,
 * and an embedded quote written as `''` (`enum('it''s')`) is unescaped to `'`.
 */
declare function parseEnumValues(typeStr: string): string[] | null;
/**
 * Builds the column documentation Markdown. `enumVals` is supplied by the caller (the dialect
 * strategy already resolved it); when omitted it falls back to the inline enum form so the
 * completion-list docs still show values without a strategy round-trip.
 */
declare function buildColumnDoc(col: ColumnInfo, tableName?: string, enumVals?: string[] | null): string;

/**
 * The user-defined enum types of one schema, as the schema query cache last loaded them. Undefined
 * until `loadEnumTypes` has run once: completion warms its caches before it looks a value up.
 */
declare function getCachedEnumTypes(connectionId: string, database: string, schema: string | undefined): EnumTypeInfo[] | undefined;
/** Loads (or refreshes) the enum types of one schema into the schema query cache. */
declare function loadEnumTypes(connectionId: string, database: string, schema: string | undefined): Promise<void>;

export { buildColumnDoc, getCachedEnumTypes, loadEnumTypes, noEnumValues, noopPrewarm, parseEnumValues };
