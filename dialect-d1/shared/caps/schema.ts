import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { sqliteFamilySchemaCapabilities } from '@ext/dialect-sqlite/shared/family/caps/schema';

/**
 * Cloudflare D1 is SQLite under the hood, so it shares SQLite's catalog. Two things differ: a D1 connection
 * names real databases (one per D1 database) rather than the one fixed `main`, and a D1 database is its own
 * file, so nothing is ever ATTACH-ed under an alias.
 */
export const d1SchemaCapabilities: CapsInput<'schema'> = {
  ...sqliteFamilySchemaCapabilities,
  fixedDatabaseName: null,
  attachedDatabasesAreSchemas: false
};
