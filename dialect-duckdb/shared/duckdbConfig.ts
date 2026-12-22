// ──────────────────────────────────────────────
// duckdbConfig — turns a saved ConnectionConfig into what `DuckDBInstance.create` and each new connection need.
// Pure (the file-exists check is injectable), so every rule here is unit-testable without opening a database.
// ──────────────────────────────────────────────

import type { ConnectionConfig } from '@shared/types/connection.types';
import { duckdbError } from './duckdbErrors';

/**
 * DuckDB connection options. A DuckDB connection is a file (`filePath`, or `:memory:`), so nothing
 * here is a credential and nothing here executes code unless `allowExtensionInstall` is set.
 */
export interface DuckdbOptions {
  /** Open the file read-only (`access_mode = READ_ONLY`). Incompatible with `:memory:`. */
  readOnly?: boolean;
  /** Fail on connect if the file does not exist, instead of creating it. */
  fileMustExist?: boolean;
  /** Let DuckDB download and install its core extensions on first use. Off unless the user turns it on. */
  allowExtensionInstall?: boolean;
  /** `memory_limit`, in DuckDB's own syntax (`'4GB'`, `'80%'`). Absent leaves DuckDB's default. */
  memoryLimit?: string;
  /** `threads`. Absent leaves DuckDB's default (one per core). */
  threads?: number;
  /**
   * `storage_compatibility_version` for a file that does not exist yet: `'latest'` (the default; no DuckDB
   * older than the bundled engine can read the file) or an older release such as `'v1.4.0'`.
   */
  storageVersion?: string;
}

declare module '@shared/types/connection.types' {
  interface ConnectionConfig {
    /** DuckDB only: open-mode and engine settings applied when the instance is created. */
    duckdbOptions?: DuckdbOptions;
  }
}

declare module '@host/shared/dialects/connection' {
  interface ExtensionFileOptionsKeys {
    duckdbOptions: DuckdbOptions;
  }
}

declare module '@host/shared/dialects/core' {
  interface ParsedConnectionInfo {
    duckdbOptions?: DuckdbOptions;
  }
}

export interface DuckdbOpenPlan {
  /** The file path, or `:memory:`. */
  path: string;
  inMemory: boolean;
  /** Opened with `access_mode = READ_ONLY`. Never true for `:memory:`. */
  readOnly: boolean;
  /** Whether downloading/installing extensions is permitted for this connection. */
  allowExtensionInstall: boolean;
  /** The second argument of `DuckDBInstance.create`. */
  options: Record<string, string>;
  /** Run on every new connection before it is used (instance settings are not per-connection). */
  sessionStatements: string[];
}

/** `4GB`, `512 MiB`, `80%`: DuckDB's `memory_limit` syntax. Anything else would reach `SET` as SQL text. */
const MEMORY_LIMIT = /^\d+(\.\d+)?\s*(B|KB|MB|GB|TB|KiB|MiB|GiB|TiB|%)$/i;
/** `v1.4.0` style, or `latest`. */
const STORAGE_VERSION = /^(latest|v\d+\.\d+\.\d+)$/;

/**
 * Validates DuckDB options without opening a file or instantiating the engine.
 * Pure, throws duckdbError('DUCKDB_BAD_OPTION', ...) on invalid options.
 */
export function validateDuckdbOptions(opts: DuckdbOptions | undefined): void {
  if (!opts) return;

  if (opts.threads !== undefined) {
    if (!Number.isInteger(opts.threads) || opts.threads < 1 || opts.threads > 256) {
      throw duckdbError('DUCKDB_BAD_OPTION', 'Threads must be a whole number from 1 to 256.');
    }
  }

  if (opts.memoryLimit) {
    const limit = opts.memoryLimit.trim();
    if (!MEMORY_LIMIT.test(limit)) {
      throw duckdbError(
        'DUCKDB_BAD_OPTION',
        `"${opts.memoryLimit}" is not a memory limit. Use a size such as 4GB or 80%.`
      );
    }
  }

  if (opts.storageVersion) {
    if (!STORAGE_VERSION.test(opts.storageVersion)) {
      throw duckdbError(
        'DUCKDB_BAD_OPTION',
        `"${opts.storageVersion}" is not a storage version. Use latest or a release such as v1.4.0.`
      );
    }
  }
}

/**
 * What to open for this connection, or an Error carrying a stable `code` for what cannot be opened.
 *
 * Extension installs stay off unless the connection asks for them, and community extensions never load
 *. Every connection runs in UTC so a TIMESTAMPTZ prints the same
 * on every machine and in dumps (D5).
 */
export function planDuckdbOpen(
  config: ConnectionConfig,
  fileExists: (path: string) => boolean
): DuckdbOpenPlan {
  const opts = config.duckdbOptions ?? {};
  const path = config.filePath?.trim() || ':memory:';
  const inMemory = path === ':memory:';
  const readOnly = !!opts.readOnly && !inMemory;
  const exists = inMemory ? true : fileExists(path);

  validateDuckdbOptions(opts);

  if (readOnly && !exists) {
    throw duckdbError(
      'DUCKDB_NOT_FOUND',
      `There is no DuckDB file at "${path}", and it is opened read-only.`
    );
  }
  if (!inMemory && !exists && opts.fileMustExist) {
    throw duckdbError(
      'DUCKDB_NOT_FOUND',
      `There is no file at "${path}", and "File must exist" is on.`
    );
  }

  const options: Record<string, string> = {
    autoinstall_known_extensions: opts.allowExtensionInstall ? 'true' : 'false',
    allow_community_extensions: 'false'
  };

  if (readOnly) options.access_mode = 'READ_ONLY';

  if (opts.threads !== undefined) {
    options.threads = String(opts.threads);
  }

  if (opts.memoryLimit) {
    options.memory_limit = opts.memoryLimit.trim();
  }

  // The format only matters when the file is being created: an existing file keeps the version it has.
  if (opts.storageVersion && !inMemory && !readOnly && !exists) {
    options.storage_compatibility_version = opts.storageVersion;
  }

  return {
    path,
    inMemory,
    readOnly,
    allowExtensionInstall: !!opts.allowExtensionInstall,
    options,
    sessionStatements: [`SET TimeZone = 'UTC'`]
  };
}
