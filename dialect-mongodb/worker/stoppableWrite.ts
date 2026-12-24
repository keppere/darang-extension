// ──────────────────────────────────────────────
// stoppableWrite.ts: one write the user can stop, with what became of it as an answer. The host passes on what a write
// answers after a Stop, but not what it throws.
// ──────────────────────────────────────────────

import { MongoError, type MongoClient } from 'mongodb';
import { errorCode } from '@shared/utils/errors';
import { mongoErrorText, type MongoErrorCode } from '@ext/dialect-mongodb/shared/mongoErrors';
import type { MongoAdapter } from './MongoAdapter';
import type { MongoRun, MongoRunSettings } from './mongoRuns';
import { isStopped, writeFailure } from './mongoWriteErrors';

export type StoppableWrite =
  | { readonly kind: 'done' }
  /** `unknown`: the server may or may not have carried it out. */
  | { readonly kind: 'failed' | 'unknown'; readonly message: string }
  /** Not confirmed: it may still be running. */
  | { readonly kind: 'stopped'; readonly message: string; readonly isConfirmed: boolean };

/** Throws only what neither the server nor a Stop says, such as that there is no connection. */
export async function runStoppableWrite(
  adapter: MongoAdapter,
  write: (client: MongoClient, run: MongoRun) => Promise<unknown>,
  settings: MongoRunSettings
): Promise<StoppableWrite> {
  let failure: StoppableWrite | undefined;
  try {
    await adapter.runStoppable(async (client, run) => {
      try {
        await write(client, run);
      } catch (err) {
        // Judged here: outside, the driver's error has become one for the window.
        if (err instanceof MongoError) {
          const kind = writeFailure(err).kind === 'unknown' ? 'unknown' : 'failed';
          failure = { kind, message: mongoErrorText(err) };
        }
        throw err;
      }
    }, settings);
    return { kind: 'done' };
  } catch (err) {
    const isUnconfirmed = errorCode(err) === ('MONGO_STOP_UNCONFIRMED' satisfies MongoErrorCode);
    if (isUnconfirmed || isStopped(err)) {
      return { kind: 'stopped', message: mongoErrorText(err), isConfirmed: !isUnconfirmed };
    }
    if (!failure) throw err;
    return failure;
  }
}
