import { errorMessage } from '@shared/utils/errors';
// ──────────────────────────────────────────────
// duckdbErrors — DuckDB errors are plain `Error`s with no code. The message starts with a category
// (`Parser Error:`, `Catalog Error:`…), and a few known IO failures have fixed wording. This is the one place
// that reads that wording, so every other layer matches on `err.code` and never on English text
// (electron/CLAUDE.md). The wording was observed against DuckDB 2.0.0.
// ──────────────────────────────────────────────

export type DuckdbErrorCode =
  | 'DUCKDB_LOCKED'
  | 'DUCKDB_NOT_A_DATABASE'
  | 'DUCKDB_NEWER_VERSION'
  | 'DUCKDB_CORRUPT'
  | 'DUCKDB_NOT_FOUND'
  | 'DUCKDB_DEPENDENCY'
  | 'DUCKDB_BAD_OPTION'
  | 'DUCKDB_NOT_CONNECTED'
  | 'DUCKDB_READ_ONLY'
  | 'DUCKDB_EXPORT_SELF_FK'
  | 'ECANCEL'
  | `DUCKDB_${string}`;

export type DuckdbError = Error & { code: string };

/** An Error that carries a stable code. */
export function duckdbError(code: DuckdbErrorCode, message: string): DuckdbError {
  const err = new Error(message) as DuckdbError;
  err.code = code;
  return err;
}

/** `Parser Error: …` → `DUCKDB_PARSER`; `TransactionContext Error: …` → `DUCKDB_TRANSACTION_CONTEXT`. */
function categoryCode(category: string): string {
  const snake = category
    .trim()
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .replace(/\s+/g, '_')
    .toUpperCase();
  return `DUCKDB_${snake}`;
}

/**
 * The driver wraps some engine errors ("Failed to extract statements: Parser Error: …"). The category is the
 * engine's, so match on the text after the wrapper.
 */
function engineText(message: string): string {
  return message.replace(/^Failed to [a-z][a-z ]*:\s*/i, '');
}

/** The code for a DuckDB error message, or undefined when it has no recognisable category. */
export function classifyDuckdbMessage(rawMessage: string): string | undefined {
  const message = engineText(rawMessage);
  if (/^INTERRUPT Error:/i.test(message)) return 'ECANCEL';
  if (/Could not set lock on file/i.test(message)) return 'DUCKDB_LOCKED';
  if (/exists, but it is not a valid DuckDB database file/i.test(message)) {
    return 'DUCKDB_NOT_A_DATABASE';
  }
  // Documented wording ("…was created with a newer version of DuckDB"); not reproducible here, so unverified.
  if (/newer version of DuckDB/i.test(message)) return 'DUCKDB_NEWER_VERSION';
  if (/Corrupt database file|^Data Corruption Error:/i.test(message)) return 'DUCKDB_CORRUPT';
  if (/database does not exist|: No such file or directory/i.test(message)) {
    return 'DUCKDB_NOT_FOUND';
  }
  if (/which is attached in read-only mode/i.test(message)) return 'DUCKDB_READ_ONLY';
  if (/self-referencing foreign key constraint/i.test(message)) {
    return 'DUCKDB_EXPORT_SELF_FK';
  }
  const match = /^([A-Za-z][A-Za-z ]*?) Error:/.exec(message);
  return match ? categoryCode(match[1]) : undefined;
}

/** A friendlier lead-in for the errors a person can act on, followed by DuckDB's own text. */
function friendly(code: string | undefined, message: string): string {
  switch (code) {
    case 'DUCKDB_LOCKED':
      return `The database file is open in another application. Close it there, or open this connection read-only if the other application only reads.\n${message}`;
    case 'DUCKDB_NOT_A_DATABASE':
      return `That file is not a DuckDB database (an empty file does not count).\n${message}`;
    case 'DUCKDB_NEWER_VERSION':
      return `That file was written by a newer DuckDB than the one built into Darang.\n${message}`;
    case 'DUCKDB_READ_ONLY':
      return `This connection is read-only, so it cannot change data. Open it read-write to edit.\n${message}`;
    case 'DUCKDB_EXPORT_SELF_FK': {
      const match =
        /table\s+["']*([^"'\s]+)["']*\s+has a self-referencing foreign key constraint/i.exec(
          message
        );
      const table = match ? match[1] : 'unknown';
      return `DuckDB cannot export a table that references itself with a foreign key (${table}). Export the tables one by one with 'Export to file…', or drop that foreign key first.\n${message}`;
    }
    default:
      return message;
  }
}

/**
 * Whatever the driver threw, as an Error with a `code`. An error that already has one (ours) passes through.
 * The original is kept as `cause`.
 */
export function toDuckdbError(err: unknown): DuckdbError {
  if (err instanceof Error && typeof (err as { code?: unknown }).code === 'string') {
    return err as DuckdbError;
  }
  const raw = errorMessage(err);
  const code = classifyDuckdbMessage(raw);
  // The driver's own wrapper ("Failed to extract statements:") says nothing a person can use.
  const out = new Error(friendly(code, engineText(raw)), { cause: err }) as DuckdbError;
  out.code = code ?? 'DUCKDB_ERROR';
  return out;
}

/** The interrupt error `worker.ts` recognises as a user cancel. */
export function cancelledError(): DuckdbError {
  return duckdbError('ECANCEL', 'Query execution was interrupted by user request.');
}
