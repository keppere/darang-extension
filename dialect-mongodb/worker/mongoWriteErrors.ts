// ──────────────────────────────────────────────
// mongoWriteErrors.ts: what became of a write that threw. It is `failed` only when nothing can have been written; when that
// is not certain it is `unknown`, and the window looks the document up.
//
// On a replica set the driver sends a write a second time when the first answer is lost, and may throw the error of the
// second try. That error can sound as if nothing was sent, or as if the server refused, while the first try was carried out.
// ──────────────────────────────────────────────

import {
  BSON,
  MongoAPIError,
  MongoError,
  MongoNetworkError,
  MongoServerError,
  MongoServerSelectionError,
  MongoWriteConcernError,
  type ClientSession
} from 'mongodb';
import { errorCode } from '@shared/utils/errors';
import { EjsonError } from '@ext/dialect-mongodb/shared/mongoEjson';
import {
  mongoErrorText,
  serverErrorNumber,
  type MongoErrorCode
} from '@ext/dialect-mongodb/shared/mongoErrors';
import type { MongoWriteOutcome } from '@ext/dialect-mongodb/shared/ops';
import { UnwritableValueError } from './bsonWriter';
import type { MongoRun, MongoRunCallOptions } from './mongoRuns';

export type MongoWriteFailure = Extract<
  MongoWriteOutcome,
  { kind: 'failed' | 'unknown' | 'refused' }
>;

export type SentWrite<T> =
  | { readonly kind: 'answered'; readonly value: T }
  /** `isNumbered`: at least one try reached the wire, with the number by which the server knows a repeated write. */
  | { readonly kind: 'threw'; readonly err: unknown; readonly isNumbered: boolean };

/** Sends one write. Throws only when the run was stopped before that. */
export async function sendWrite<T>(
  run: MongoRun,
  send: (options: MongoRunCallOptions) => Promise<T>
): Promise<SentWrite<T>> {
  const options = run.options();
  const numberOf = ({ serverSession }: ClientSession) => serverSession.txnNumber;
  const before = numberOf(options.session);
  try {
    return { kind: 'answered', value: await send(options) };
  } catch (err) {
    return { kind: 'threw', err, isNumbered: numberOf(options.session) !== before };
  }
}

export function isStopped(err: unknown): boolean {
  return errorCode(err) === ('MONGO_STOPPED' satisfies MongoErrorCode);
}

export function isDisconnected(err: unknown): boolean {
  return err instanceof MongoNetworkError || err instanceof MongoServerSelectionError;
}

/** What every message says about a write whose outcome is not known. */
export const UNKNOWN_WRITE = 'The write may or may not have been applied.';

/** Another write changed the document while a transaction was changing it. */
const WRITE_CONFLICT = 112;

/**
 * The server broke off, or was no longer the primary. An insert of several documents may have done some of them, and as
 * the answer to a second try it says nothing about the first.
 */
export const BROKEN_OFF: ReadonlySet<number> = new Set([
  6, 7, 24, 50, 89, 91, 134, 189, 202, 237, 262, 279, 290, 9001, 10058, 10107, 11600, 11601, 11602,
  13435, 13436
]);

/** `insertMany` wraps any error of the driver into one that looks like the server's, but without a code of its own. */
export function serverCode(err: MongoError): number | undefined {
  const isAnswer = err instanceof MongoServerError && !('reason' in err);
  return isAnswer ? serverErrorNumber(err) : undefined;
}

export function mayBeWritten(err: MongoError, isNumbered: boolean): boolean {
  if (err.hasErrorLabel('NoWritesPerformed')) return false;
  if (err instanceof MongoWriteConcernError) return true;
  const code = serverCode(err);
  if (code !== undefined) return err.hasErrorLabel('RetryableWriteError') || BROKEN_OFF.has(code);
  if (isNumbered) return true;
  const isNothingSent =
    err instanceof MongoServerSelectionError || 'reason' in err || err instanceof MongoAPIError;
  return !isNothingSent;
}

function valueRefusal(err: unknown): MongoWriteFailure | undefined {
  const isRefused =
    err instanceof UnwritableValueError ||
    err instanceof EjsonError ||
    err instanceof BSON.BSONError;
  return isRefused ? { kind: 'refused', reason: err.message } : undefined;
}

function asMongoError(err: unknown): MongoError {
  // Neither the server's nor the driver's: a Stop, or a bug.
  if (!(err instanceof MongoError)) throw err;
  return err;
}

/** A server's message ends with a full stop, or with none. */
export function withSentence(message: string, sentence: string): string {
  return `${message.replace(/[.\s]+$/, '')}. ${sentence}`;
}

function unknownOutcome(err: MongoError): MongoWriteFailure {
  return { kind: 'unknown', message: withSentence(mongoErrorText(err), UNKNOWN_WRITE) };
}

/** The outcome of a write outside a transaction. */
export function writeFailure(err: unknown, isNumbered = false): MongoWriteFailure {
  const refusal = valueRefusal(err);
  if (refusal) return refusal;
  const failure = asMongoError(err);
  return mayBeWritten(failure, isNumbered)
    ? unknownOutcome(failure)
    : { kind: 'failed', message: mongoErrorText(failure) };
}

/** Before the commit nothing is saved, whatever became of the write itself. */
export function undoneFailure(err: unknown): MongoWriteFailure {
  const refusal = valueRefusal(err);
  if (refusal) return refusal;
  const failure = asMongoError(err);
  if (serverCode(failure) === WRITE_CONFLICT) {
    return {
      kind: 'failed',
      message: 'Someone else was changing this document at the same time. Reload it and try again.'
    };
  }
  return { kind: 'failed', message: `Nothing was saved: ${mongoErrorText(failure)}` };
}

/** The server says so when it undid a transaction; anything else leaves the commit open. */
export function commitFailure(err: unknown): MongoWriteFailure {
  const failure = asMongoError(err);
  const isUndone =
    serverCode(failure) !== undefined && failure.hasErrorLabel('TransientTransactionError');
  return isUndone ? undoneFailure(failure) : unknownOutcome(failure);
}
