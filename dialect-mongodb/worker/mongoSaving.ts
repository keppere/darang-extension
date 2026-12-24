// ──────────────────────────────────────────────
// mongoSaving.ts: sends planned writes, one by one or in one transaction, and says for each what became of it.
//
// `editPlan.ts` puts what the user saw into the filter of a write, so a document that changed meanwhile is not matched.
// Then it is read again by its key, to tell "changed" from "gone". A write whose answer never came is `unknown`: nothing
// here sends one again. (On a replica set the driver may, once, with a number by which the server knows it has done it.)
// ──────────────────────────────────────────────

import {
  MongoError,
  MongoNetworkError,
  MongoServerError,
  MongoServerSelectionError,
  MongoWriteConcernError,
  ReadPreference,
  WriteConcern,
  type Collection,
  type CollationOptions,
  type MongoClient
} from 'mongodb';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import { log as rootLog } from '@host/worker/log';
import { EjsonError, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import type { MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import type {
  MongoCollectionTarget,
  MongoWriteOutcome,
  MongoWriteResult
} from '@ext/dialect-mongodb/shared/ops';
import { readBson } from './bsonReader';
import { collationOption, UnwritableValueError } from './bsonWriter';
import { readRaw } from './mongoReads';
import type { MongoRun, MongoRunCallOptions } from './mongoRuns';

const log = rootLog.child('mongodb-writes');

export const NO_TRANSACTIONS =
  'All or nothing needs a transaction, which a standalone server does not have.';

/** Another write changed the document while a transaction was changing it. */
const WRITE_CONFLICT = 112;
const BUSY: MongoWriteFailure = {
  kind: 'failed',
  message: 'Someone else was changing this document at the same time. Reload it and try again.'
};
/** The server took no writes at all, so nothing was written. */
const NOT_PRIMARY: ReadonlySet<unknown> = new Set([10107, 13435]);

export type MongoWriteFailure = Extract<
  MongoWriteOutcome,
  { kind: 'failed' | 'unknown' | 'refused' }
>;

/** One write on one document, ready to be sent. */
export interface PlannedStep {
  readonly kind: 'write';
  readonly keyFilter: MongoObject;
  readonly collation: MongoObject;
  readonly isDelete: boolean;
  /** Resolves to how many documents matched: one or none. */
  send(options: MongoRunCallOptions & { readonly collation: CollationOptions }): Promise<number>;
}

/** `decided`: known without asking the server. */
export type SaveStep =
  PlannedStep | { readonly kind: 'decided'; readonly outcome: MongoWriteOutcome };

export interface WriteScope {
  readonly client: MongoClient;
  readonly run: MongoRun;
  readonly request: MongoCollectionTarget;
  readonly collection: Collection;
}

/** A connection may ask for no answer at all (`w=0`), but then no save could be reported. */
function writeConcernOf(client: MongoClient): WriteConcern | undefined {
  return client.writeConcern?.w === 0 ? new WriteConcern(1) : client.writeConcern;
}

export function writeScope(
  client: MongoClient,
  run: MongoRun,
  request: MongoCollectionTarget
): WriteScope {
  const writeConcern = writeConcernOf(client);
  const collection = client.db(request.database).collection(request.collection, { writeConcern });
  return { client, run, request, collection };
}

export function refusedAll(count: number, reason: string): MongoWriteResult {
  return { outcomes: Array.from({ length: count }, () => ({ kind: 'refused', reason })) };
}

// ── What an error means ──

/** Whether the server may have written although it did not say so. */
function isAnswerLost(err: MongoError): boolean {
  if (err instanceof MongoNetworkError || err instanceof MongoWriteConcernError) return true;
  if (err instanceof MongoServerError && NOT_PRIMARY.has(err.code)) return false;
  return (
    err.hasErrorLabel('RetryableWriteError') || err.hasErrorLabel('UnknownTransactionCommitResult')
  );
}

function isDisconnected(err: unknown): boolean {
  return err instanceof MongoNetworkError || err instanceof MongoServerSelectionError;
}

/** The outcome of a write that threw. Throws what is neither the server's nor the driver's: a Stop, or a bug. */
export function writeFailure(err: unknown): MongoWriteFailure {
  if (err instanceof UnwritableValueError || err instanceof EjsonError) {
    return { kind: 'refused', reason: err.message };
  }
  if (!(err instanceof MongoError)) throw err;
  if (!isAnswerLost(err)) return { kind: 'failed', message: errorMessage(err) };
  return {
    kind: 'unknown',
    message: `The server did not confirm it, so it may or may not be saved: ${errorMessage(err)}`
  };
}

// ── After a write ──

type DocumentKey = Pick<PlannedStep, 'keyFilter' | 'collation'>;

async function readAgain(
  scope: WriteScope,
  { keyFilter, collation }: DocumentKey
): Promise<string | undefined> {
  const lookup = { filter: keyFilter, collation };
  // A secondary may not have the write yet.
  const { client, run, request } = scope;
  const bytes = await readRaw(client, run, request, lookup, ReadPreference.primary);
  return bytes && writeEjson(readBson(bytes));
}

/** The write went through, whether or not the document can be read again. */
export async function savedDocument(
  scope: WriteScope,
  key: DocumentKey
): Promise<MongoWriteOutcome> {
  try {
    const documentEjson = await readAgain(scope, key);
    return { kind: 'done', ...(documentEjson !== undefined ? { documentEjson } : {}) };
  } catch (err) {
    if (err instanceof MongoError) return { kind: 'done' };
    throw err;
  }
}

/** The filter did not match: someone changed the document, or deleted it. */
async function unmatchedDocument(scope: WriteScope, key: DocumentKey): Promise<MongoWriteOutcome> {
  try {
    const documentEjson = await readAgain(scope, key);
    return documentEjson === undefined ? { kind: 'gone' } : { kind: 'conflict', documentEjson };
  } catch (err) {
    if (!(err instanceof MongoError)) throw err;
    return {
      kind: 'failed',
      message: `Not saved, because the document was changed or deleted since it was loaded. It could not be read again: ${errorMessage(err)}`
    };
  }
}

function sentStep(scope: WriteScope, step: PlannedStep): Promise<MongoWriteOutcome> {
  return step.isDelete ? Promise.resolve({ kind: 'done' }) : savedDocument(scope, step);
}

function send(scope: WriteScope, step: PlannedStep): Promise<number> {
  return step.send({ ...scope.run.options(), collation: collationOption(step.collation) });
}

// ── One by one ──

async function saveEach(
  scope: WriteScope,
  steps: readonly SaveStep[]
): Promise<MongoWriteOutcome[]> {
  const outcomes: MongoWriteOutcome[] = [];
  let isConnectionLost = false;
  for (const step of steps) {
    if (step.kind === 'decided') {
      outcomes.push(step.outcome);
    } else if (isConnectionLost) {
      // Each try would wait for a server again.
      outcomes.push({ kind: 'failed', message: 'Not tried, because the connection was lost.' });
    } else {
      try {
        const matched = await send(scope, step);
        outcomes.push(await (matched > 0 ? sentStep(scope, step) : unmatchedDocument(scope, step)));
      } catch (err) {
        outcomes.push(writeFailure(err));
        isConnectionLost = isDisconnected(err);
      }
    }
  }
  return outcomes;
}

// ── All or nothing ──

type TransactionResult<T> =
  | { readonly kind: 'committed' }
  | { readonly kind: 'undone'; readonly why: T }
  /** The commit itself failed: the same for every write in it. */
  | { readonly kind: 'notCommitted'; readonly outcome: MongoWriteFailure };

/** Commits what `work` sends, unless it returns a reason to undo it. Nothing is ever sent twice. */
export async function inTransaction<T>(
  { client, run }: WriteScope,
  work: () => Promise<T | undefined>
): Promise<TransactionResult<T>> {
  const { session } = run.options();
  session.startTransaction({
    writeConcern: writeConcernOf(client),
    // The connection may read from secondaries; a transaction cannot.
    readPreference: ReadPreference.primary
  });
  const undo = () => bestEffort(session.abortTransaction(), 'undo a transaction', log);
  let why: T | undefined;
  try {
    why = await work();
    // Throws when the run was stopped meanwhile, which must not end in a commit.
    if (why === undefined) run.options();
  } catch (err) {
    await undo();
    throw err;
  }
  if (why !== undefined) {
    await undo();
    return { kind: 'undone', why };
  }
  try {
    await session.commitTransaction();
    return { kind: 'committed' };
  } catch (err) {
    return { kind: 'notCommitted', outcome: writeFailure(err) };
  }
}

/** Before the commit nothing is saved, so a lost answer is a plain failure. */
export function undoneFailure(failure: MongoWriteFailure): MongoWriteFailure {
  return failure.kind === 'unknown'
    ? { kind: 'failed', message: 'The connection was lost, so nothing was saved.' }
    : failure;
}

interface Undoing {
  readonly step: PlannedStep;
  /** Absent when the document was no longer what the user saw. */
  readonly failure?: MongoWriteFailure;
}

async function sendAll(
  scope: WriteScope,
  steps: readonly SaveStep[]
): Promise<Undoing | undefined> {
  for (const step of steps) {
    if (step.kind === 'decided') continue;
    try {
      if ((await send(scope, step)) === 0) return { step };
    } catch (err) {
      const isBusy = err instanceof MongoServerError && err.code === WRITE_CONFLICT;
      return { step, failure: isBusy ? BUSY : undoneFailure(writeFailure(err)) };
    }
  }
  return undefined;
}

async function saveTogether(
  scope: WriteScope,
  steps: readonly SaveStep[]
): Promise<MongoWriteOutcome[]> {
  const each = (outcomeOf: (step: PlannedStep) => MongoWriteOutcome) =>
    steps.map(step => (step.kind === 'decided' ? step.outcome : outcomeOf(step)));
  const isBlocked = steps.some(
    step => step.kind === 'decided' && step.outcome.kind !== 'unchanged'
  );
  if (isBlocked || steps.every(step => step.kind === 'decided')) {
    return each(() => ({ kind: 'notSaved' }));
  }
  const result = await inTransaction(scope, () => sendAll(scope, steps));
  if (result.kind === 'notCommitted') return each(() => result.outcome);
  if (result.kind === 'undone') {
    const { step: culprit, failure } = result.why;
    const reason = failure ?? (await unmatchedDocument(scope, culprit));
    return each(step => (step === culprit ? reason : { kind: 'notSaved' }));
  }
  const outcomes: MongoWriteOutcome[] = [];
  for (const step of steps) {
    outcomes.push(step.kind === 'decided' ? step.outcome : await sentStep(scope, step));
  }
  return outcomes;
}

export async function saveSteps(
  scope: WriteScope,
  steps: readonly SaveStep[],
  allOrNothing: boolean
): Promise<MongoWriteResult> {
  return { outcomes: await (allOrNothing ? saveTogether : saveEach)(scope, steps) };
}
