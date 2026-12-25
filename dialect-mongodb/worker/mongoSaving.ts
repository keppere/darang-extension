// ──────────────────────────────────────────────
// mongoSaving.ts: sends planned writes, one by one or in one transaction, and says for each what became of it.
//
// `editPlan.ts` puts what the user saw into the filter of a write, so a document that changed meanwhile is not matched.
// Then it is read again by its key, to tell "changed" from "gone". A write whose answer never came is `unknown`: nothing
// here sends one again. (On a replica set the driver may, once, with a number by which the server knows it has done it.)
// ──────────────────────────────────────────────

import {
  MongoError,
  ReadPreference,
  WriteConcern,
  type Collection,
  type CollationOptions,
  type MongoClient
} from 'mongodb';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { mongoErrorText } from '@ext/dialect-mongodb/shared/mongoErrors';
import type { MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import type {
  MongoCollectionTarget,
  MongoWriteOutcome,
  MongoWriteResult
} from '@ext/dialect-mongodb/shared/ops';
import { readBson } from './bsonReader';
import { collationOption } from './bsonWriter';
import { readRaw } from './mongoReads';
import type { MongoRun, MongoRunCallOptions } from './mongoRuns';
import {
  commitFailure,
  isDisconnected,
  isStopped,
  sendWrite,
  undoneFailure,
  writeFailure,
  type MongoWriteFailure,
  type SentWrite
} from './mongoWriteErrors';

const log = rootLog.child('mongodb-writes');

export const NO_TRANSACTIONS =
  'All or nothing needs a transaction, which a standalone server does not have.';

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
    if (err instanceof MongoError || isStopped(err)) return { kind: 'done' };
    throw err;
  }
}

/** The filter did not match: someone changed the document, or deleted it. */
async function unmatchedDocument(scope: WriteScope, key: DocumentKey): Promise<MongoWriteOutcome> {
  try {
    const documentEjson = await readAgain(scope, key);
    return documentEjson === undefined ? { kind: 'gone' } : { kind: 'conflict', documentEjson };
  } catch (err) {
    if (!(err instanceof MongoError) && !isStopped(err)) throw err;
    return {
      kind: 'failed',
      message: `Not saved, because the document was changed or deleted since it was loaded. It could not be read again: ${mongoErrorText(err)}`
    };
  }
}

function sentStep(scope: WriteScope, step: PlannedStep): Promise<MongoWriteOutcome> {
  return step.isDelete ? Promise.resolve({ kind: 'done' }) : savedDocument(scope, step);
}

function send({ run }: WriteScope, step: PlannedStep): Promise<SentWrite<number>> {
  return sendWrite(run, options =>
    step.send({ ...options, collation: collationOption(step.collation) })
  );
}

// ── One by one ──

/** What became of a step, and what to say of all those after it when they are not to be tried. */
interface StepResult {
  readonly outcome: MongoWriteOutcome;
  readonly rest?: MongoWriteOutcome;
}

async function saveStep(scope: WriteScope, step: PlannedStep): Promise<StepResult> {
  let sent: SentWrite<number>;
  try {
    sent = await send(scope, step);
  } catch (err) {
    if (!isStopped(err)) throw err;
    return { outcome: { kind: 'notSaved' }, rest: { kind: 'notSaved' } };
  }
  if (sent.kind === 'answered') {
    return { outcome: await (sent.value > 0 ? sentStep : unmatchedDocument)(scope, step) };
  }
  const outcome = writeFailure(sent.err, sent.isNumbered);
  // Each try would wait for a server again.
  return isDisconnected(sent.err)
    ? { outcome, rest: { kind: 'failed', message: 'Not tried, because the connection was lost.' } }
    : { outcome };
}

async function saveEach(
  scope: WriteScope,
  steps: readonly SaveStep[]
): Promise<MongoWriteOutcome[]> {
  const outcomes: MongoWriteOutcome[] = [];
  let rest: MongoWriteOutcome | undefined;
  for (const step of steps) {
    if (step.kind === 'decided') {
      outcomes.push(step.outcome);
    } else if (rest) {
      outcomes.push(rest);
    } else {
      const result = await saveStep(scope, step);
      outcomes.push(result.outcome);
      rest = result.rest;
    }
  }
  return outcomes;
}

// ── All or nothing ──

type TransactionResult<T> =
  | { readonly kind: 'committed' }
  | { readonly kind: 'undone'; readonly why: T }
  | { readonly kind: 'stopped' }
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
    if (isStopped(err)) return { kind: 'stopped' };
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
    return { kind: 'notCommitted', outcome: commitFailure(err) };
  }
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
    const sent = await send(scope, step);
    if (sent.kind === 'threw') return { step, failure: undoneFailure(sent.err) };
    if (sent.value === 0) return { step };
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
  if (result.kind === 'stopped') return each(() => ({ kind: 'notSaved' }));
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
