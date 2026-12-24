// ──────────────────────────────────────────────
// mongoWriteNote.ts: the one sentence a statement of the query mode adds to its error about what it has written.
// ──────────────────────────────────────────────

import { MongoBulkWriteError, MongoError, MongoWriteConcernError } from 'mongodb';
import { guardMongoCommand } from '@ext/dialect-mongodb/shared';
import type { MongoCommand } from '@ext/dialect-mongodb/shared/mongoScript';
import { BROKEN_OFF, mayBeWritten, serverCode, UNKNOWN_WRITE } from './mongoWriteErrors';

export const PARTLY_WRITTEN = 'The write may have stopped halfway: changes already made stay.';

/** What is written beyond the counts the driver gives. */
type Rest = 'none' | 'partly' | 'unknown';

/**
 * Codes of a command that was refused before its first document. Any other one can come from a later document, such as a
 * duplicate key or a value the operator cannot change.
 */
const NOT_STARTED: ReadonlySet<number> = new Set([
  9, 13, 18, 26, 40, 59, 72, 73, 115, 166, 40324, 40415
]);

const WRITTEN = ['inserted', 'modified', 'deleted', 'upserted'] as const;

/** Whether one command can change several documents and stop between two of them. */
function changesMany(command: MongoCommand): boolean {
  switch (command.kind) {
    case 'updateMany':
    case 'deleteMany':
    case 'aggregate':
    case 'runCommand':
    case 'adminCommand':
    case 'dropDatabase':
      return true;
    default:
      return false;
  }
}

function hasManyAt(command: MongoCommand, place: number): boolean {
  const operation = command.kind === 'bulkWrite' ? command.operations.items[place] : undefined;
  const name = operation?.kind === 'object' ? operation.entries[0]?.[0] : undefined;
  return name === 'updateMany' || name === 'deleteMany';
}

function countsText({ result }: MongoBulkWriteError): string {
  return WRITTEN.flatMap(name => {
    const count = result[`${name}Count`];
    return count > 0 ? [`${count.toLocaleString('en-US')} ${name}`] : [];
  }).join(', ');
}

function restOfBatches(command: MongoCommand, err: MongoBulkWriteError, isNumbered: boolean): Rest {
  const refused = err.result.getWriteErrors();
  if (refused.length > 0) {
    if (refused.some(({ code }) => BROKEN_OFF.has(code))) return 'unknown';
    return refused.some(({ index }) => hasManyAt(command, index)) ? 'partly' : 'none';
  }
  // Written, and waiting for the other members of the replica set failed.
  if (err.result.getWriteConcernError()) return countsText(err) ? 'none' : 'unknown';
  // The counts are those of the batches before this one.
  const code = serverCode(err);
  if (code !== undefined && NOT_STARTED.has(code)) return 'none';
  // An answer to a second try says nothing about the first.
  if (code !== undefined && !err.hasErrorLabel('RetryableWriteError')) return 'partly';
  return mayBeWritten(err, isNumbered) ? 'unknown' : 'none';
}

function noteOfBatches(
  command: MongoCommand,
  err: MongoBulkWriteError,
  isNumbered: boolean
): string | undefined {
  const counts = countsText(err);
  const rest = restOfBatches(command, err, isNumbered);
  if (counts) {
    return `Changes already made stay: ${counts}${rest === 'none' ? '' : ', and possibly more'}.`;
  }
  if (rest === 'unknown') return UNKNOWN_WRITE;
  if (rest === 'partly') return PARTLY_WRITTEN;
  return err.result.getWriteErrors().length > 0 ? 'Nothing was written.' : undefined;
}

/**
 * What the statement that threw `err` may have written; absent for a read, and when it was refused as a whole.
 * `isNumbered` as in `SentWrite`.
 */
export function writeNote(
  command: MongoCommand,
  err: unknown,
  isNumbered: boolean
): string | undefined {
  // What is not the driver's was thrown before anything was sent, such as a value BSON cannot hold.
  if (guardMongoCommand(command).access === 'read' || !(err instanceof MongoError)) {
    return undefined;
  }
  if (err instanceof MongoBulkWriteError) return noteOfBatches(command, err, isNumbered);
  if (err instanceof MongoWriteConcernError) return UNKNOWN_WRITE;
  const code = serverCode(err);
  if (code !== undefined && changesMany(command)) {
    return NOT_STARTED.has(code) ? undefined : PARTLY_WRITTEN;
  }
  return mayBeWritten(err, isNumbered) ? UNKNOWN_WRITE : undefined;
}
