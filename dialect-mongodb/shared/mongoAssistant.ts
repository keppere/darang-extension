// ──────────────────────────────────────────────
// How the assistant reads a MongoDB server: the words it is told, its sample query, the reads it may not run, and
// results without the server's own credentials.
//
// MongoDB keeps password hashes in `admin.system.users`. A read of it may not compute with them, since a computed
// value has a new name and no trace of where it came from; the plain documents are shown with the hashes masked.
// ──────────────────────────────────────────────

import type { QueryResult } from '@shared/types/query.types';
import { guardMongoCommand } from './mongoGuard';
import { MONGO_REDACTED } from './mongoRedactor';
import { parseMongoScript, type MongoCommand } from './mongoScript';
import { objectEntry, type MongoObject, type MongoValue } from './mongoValue';

export const MONGO_READ_STATEMENT =
  'one mongosh statement that only reads, such as db.orders.find({ status: "paid" }).sort({ createdAt: -1 }).limit(20), ' +
  'db.orders.aggregate([…]), countDocuments or distinct (no JavaScript, variables or functions)';

/** `name` can come from the model, so it goes in as a quoted string, whatever it holds. */
export function mongoSampleQuery(name: string, limit: number): string {
  return `db.getCollection(${JSON.stringify(name)}).find({}).limit(${limit})`;
}

// ── Where the server keeps credentials ──

/** Users with their hashes, old copies of them, and the keys the cluster signs with. */
const CREDENTIAL_COLLECTIONS: ReadonlySet<string> = new Set([
  'system.users',
  'system.new_users',
  'system.backup_users',
  'system.keys',
  // The log of every write, those to the users included.
  'oplog.rs',
  'oplog.$main'
]);

const CREDENTIAL_COMMANDS: ReadonlySet<string> = new Set(['usersInfo']);

/** Text that is only in a stored credential, however it is nested. */
const CREDENTIAL_TEXT_RE = /\b(?:storedKey|serverKey|MONGODB-CR)\b|SCRAM-SHA-(?:1|256)"?: \{/;
const CREDENTIAL_FIELDS: ReadonlySet<string> = new Set(['credentials', 'key', 'pwd']);

/** Every name and text in a command. */
function* textsOf(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value;
  else if (Array.isArray(value)) for (const item of value) yield* textsOf(item);
  else if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) yield* textsOf(child);
  }
}

function readsCredentials(command: MongoCommand): boolean {
  for (const text of textsOf(command)) {
    if (CREDENTIAL_COLLECTIONS.has(text) || CREDENTIAL_COMMANDS.has(text)) return true;
  }
  return false;
}

/** A plain read of whole documents or named fields, which leaves every credential under its own name. */
function keepsNames(command: MongoCommand): boolean {
  if (command.kind !== 'find' && command.kind !== 'findOne') return false;
  for (const text of textsOf([command.filter, command.options])) {
    // `credentials.…` in a filter or sort finds a hash out by asking; `$…` computes with fields.
    if (/credentials|\bkey\b|^\$(?!(?:eq|ne|in|nin|gte?|lte?|exists|and|or)$)/i.test(text))
      return false;
  }
  const projection = objectEntry(command.options, 'projection');
  return (
    projection === undefined || (projection.kind === 'object' && isPlainProjection(projection))
  );
}

function isPlainProjection(projection: MongoObject): boolean {
  return projection.entries.every(([, value]: readonly [string, MongoValue]) =>
    ['bool', 'int', 'long', 'double'].includes(value.kind)
  );
}

// ── Reads the assistant may not run ──

export function refuseMongoRead(query: string): string | undefined {
  const parsed = parseMongoScript(query);
  if (!parsed.ok) return `Line ${parsed.error.line}: ${parsed.error.message}`;
  if (parsed.statements.length !== 1) return 'Run one statement at a time.';
  const [{ command }] = parsed.statements;
  const [reason] = guardMongoCommand(command).confirm;
  if (reason) return `A person has to confirm this first. ${reason}`;
  if (waits(command)) return 'This read waits for new data, so it was not run.';
  if (readsCredentials(command) && !keepsNames(command)) {
    return "This collection holds the server's own password hashes, so only a plain find() on it is allowed.";
  }
  return undefined;
}

/** Reads that end only when something happens: a change stream, a tailable cursor, a `hello` that waits. */
function waits(command: MongoCommand): boolean {
  if (command.kind === 'aggregate') {
    return command.pipeline.items.some(
      stage => stage.kind === 'object' && objectEntry(stage, '$changeStream') !== undefined
    );
  }
  if (command.kind !== 'runCommand' && command.kind !== 'adminCommand') return false;
  for (const text of textsOf(command)) {
    if (['$changeStream', 'tailable', 'awaitData', 'maxAwaitTimeMS'].includes(text)) return true;
  }
  return false;
}

// ── Results as the assistant sees them ──

/** Used for its own reads and for the preview of an open query tab, which may hold any statement the user ran. */
export function mongoReadResults(query: string, results: QueryResult[]): QueryResult[] {
  const parsed = parseMongoScript(query);
  // Without knowing which statement made which result, none can be judged.
  if (!parsed.ok || parsed.statements.length !== results.length) {
    return results.map(withholdAll);
  }
  return results.map((result, at) => {
    const { command } = parsed.statements[at];
    const isSource = readsCredentials(command);
    if (isSource && !keepsNames(command) && !isUsersInfo(command)) return withholdAll(result);
    return {
      ...result,
      rows: result.rows.map(row =>
        Object.fromEntries(
          Object.entries(row).map(([name, value]) => [
            name,
            holdsCredential(name, value, isSource) ? MONGO_REDACTED : value
          ])
        )
      )
    };
  });
}

function isUsersInfo(command: MongoCommand): boolean {
  return (
    (command.kind === 'runCommand' || command.kind === 'adminCommand') &&
    command.command.entries[0]?.[0] === 'usersInfo'
  );
}

function holdsCredential(name: string, value: unknown, isSource: boolean): boolean {
  if (value === null || value === undefined) return false;
  if (isSource && CREDENTIAL_FIELDS.has(name)) return true;
  return typeof value === 'string' && CREDENTIAL_TEXT_RE.test(value);
}

function withholdAll(result: QueryResult): QueryResult {
  return {
    ...result,
    rows: result.rows.map(row =>
      Object.fromEntries(Object.keys(row).map(name => [name, MONGO_REDACTED]))
    )
  };
}
