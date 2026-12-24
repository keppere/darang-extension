// ──────────────────────────────────────────────
// ops.validation.ts: reading and saving the validation rules of a collection, and which documents break a draft of them.
//
// The server says why a document breaks its rules only when it refuses a write, and a check must not write. So the
// failing documents are found with `$nor` around the draft, and then asked for against each single rule of it.
// ──────────────────────────────────────────────

import { ReadPreference, type Collection, type Document, type MongoClient } from 'mongodb';
import type { DialectWorkerOps } from '@host/worker/dialect';
import { mongoError } from '@ext/dialect-mongodb/shared';
import { readEjsonObject, writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import {
  mongoObject,
  objectEntry,
  type MongoObject,
  type MongoValue
} from '@ext/dialect-mongodb/shared/mongoValue';
import type { MongoCollectionTarget } from '@ext/dialect-mongodb/shared/ops';
import {
  normalRules,
  NO_RULES,
  sameRules,
  VALIDATION_ACTIONS,
  VALIDATION_LEVELS,
  validatorRefusal,
  VALIDATOR_TEST_BUDGET,
  type MongoFailedRule,
  type MongoFailingDocument,
  type MongoSetValidatorRequest,
  type MongoSetValidatorResult,
  type MongoTestValidatorRequest,
  type MongoValidation,
  type MongoValidationRules,
  type MongoValidatorTest,
  type ValidatorTestBudget
} from '@ext/dialect-mongodb/shared/validationOps';
import { validatorParts, type ValidatorPart } from '@ext/dialect-mongodb/shared/validatorParts';
import { toBson, toBsonDocument } from './bsonWriter';
import type { MongoAdapter } from './MongoAdapter';
import { SECONDARY_REFUSAL } from './mongoCollection';
import type { MongoRun } from './mongoRuns';
import { readRaw } from './schemaAnalysis';

const UNAUTHORIZED = 13;
const TIME_LIMIT_EXCEEDED = 50;

/** The databases in which the server allows no rules. */
const SERVER_DATABASES: ReadonlySet<string> = new Set(['admin', 'config', 'local']);

function hasCode(err: unknown, code: number): boolean {
  return (err as { code?: unknown }).code === code;
}

// ── The rules that are there ──

interface ListedCollection {
  readonly kind: string;
  readonly rules: MongoValidationRules;
}

async function readRules(
  client: MongoClient,
  run: MongoRun,
  { database, collection }: MongoCollectionTarget,
  readPreference: ReadPreference
): Promise<ListedCollection> {
  const [raw] = await client
    .db(database)
    .listCollections({ name: collection }, { ...run.options(), raw: true, readPreference })
    .toArray()
    .catch((err: unknown) => {
      if (!hasCode(err, UNAUTHORIZED)) throw err;
      throw mongoError(
        'MONGO_REFUSED',
        'This user may not see the options of the collections in this database, and the validation rules are one of them.'
      );
    });
  if (!raw) {
    throw mongoError('MONGO_REFUSED', `There is no collection "${collection}" in "${database}".`);
  }
  const listed = readRaw(raw);
  const options = objectEntry(listed, 'options');
  return {
    kind: textOf(objectEntry(listed, 'type')) ?? 'collection',
    rules: options?.kind === 'object' ? rulesIn(options) : NO_RULES
  };
}

const textOf = (value: MongoValue | undefined) =>
  value?.kind === 'string' ? value.value : undefined;

function rulesIn(options: MongoObject): MongoValidationRules {
  const validator = objectEntry(options, 'validator');
  return normalRules({
    ...(validator && { validatorEjson: writeEjson(validator) }),
    level: known(objectEntry(options, 'validationLevel'), VALIDATION_LEVELS, NO_RULES.level),
    action: known(objectEntry(options, 'validationAction'), VALIDATION_ACTIONS, NO_RULES.action)
  });
}

/** A setting of a newer server must not be shown, and then saved, as another one. */
function known<T extends string>(
  value: MongoValue | undefined,
  choices: readonly T[],
  missing: T
): T {
  if (!value) return missing;
  const choice = choices.find(name => name === textOf(value));
  if (choice === undefined) {
    throw mongoError(
      'MONGO_UNSUPPORTED',
      'The rules of this collection use a setting that is not known here, so they cannot be edited.'
    );
  }
  return choice;
}

function whyUnsupported(target: MongoCollectionTarget, kind: string): string | undefined {
  if (kind === 'view') return 'A view has no validation rules. The collection it reads has.';
  if (kind === 'timeseries') return 'A time series collection cannot have validation rules.';
  if (target.collection.startsWith('system.') || SERVER_DATABASES.has(target.database)) {
    return 'A collection of the server itself cannot have validation rules.';
  }
  return undefined;
}

function whyNotSaved(adapter: MongoAdapter): string | undefined {
  if (adapter.isReadOnly) return 'This connection is read-only.';
  return adapter.server.isDirectSecondary ? SECONDARY_REFUSAL : undefined;
}

/** `errorAndLog` came with MongoDB 8.1. */
function hasErrorAndLog(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map(part => Number.parseInt(part, 10));
  return major > 8 || (major === 8 && minor >= 1);
}

function readValidator(
  adapter: MongoAdapter,
  target: MongoCollectionTarget,
  signal: AbortSignal
): Promise<MongoValidation> {
  return adapter.runStoppable(
    async (client, run) => {
      const { kind, rules } = await readRules(client, run, target, client.readPreference);
      const unsupported = whyUnsupported(target, kind);
      const saveRefusal = whyNotSaved(adapter);
      return {
        rules,
        hasErrorAndLog: hasErrorAndLog(await adapter.getVersion()),
        ...(unsupported && { unsupported }),
        ...(saveRefusal && { saveRefusal })
      };
    },
    { signal }
  );
}

// ── Saving ──

const MAY_NOT_SAVE =
  'This user may not change validation rules. That takes the action "collMod", which the role "dbAdmin" has and "readWrite" does not.';

function checkedValidator(ejson: string): MongoObject {
  const validator = readEjsonObject(ejson);
  const refusal = validatorRefusal(validator);
  if (refusal) throw mongoError('MONGO_UNSUPPORTED', refusal);
  return validator;
}

function setValidator(
  adapter: MongoAdapter,
  { loaded, rules, ...target }: MongoSetValidatorRequest,
  signal: AbortSignal
): Promise<MongoSetValidatorResult> {
  const refusal = whyNotSaved(adapter);
  if (refusal) throw mongoError('MONGO_READ_ONLY', refusal);
  const wanted = normalRules(rules);
  return adapter.runStoppable(
    async (client, run): Promise<MongoSetValidatorResult> => {
      // A secondary may not have the last change yet.
      const read = () => readRules(client, run, target, ReadPreference.primary);
      const { kind, rules: current } = await read();
      const unsupported = whyUnsupported(target, kind);
      if (unsupported) throw mongoError('MONGO_UNSUPPORTED', unsupported);
      // Also after a save whose answer was lost.
      if (sameRules(current, wanted)) return { kind: 'saved', rules: current };
      if (!sameRules(current, loaded)) return { kind: 'conflict', current };
      const { validatorEjson } = wanted;
      const command = {
        collMod: target.collection,
        // Rules that stay are not sent again: they are the server's, whatever is in them.
        ...(validatorEjson !== current.validatorEjson && {
          validator:
            validatorEjson === undefined ? {} : toBsonDocument(checkedValidator(validatorEjson))
        }),
        validationLevel: wanted.level,
        validationAction: wanted.action
      };
      await client
        .db(target.database)
        .command(command, run.options())
        .catch((err: unknown) => {
          throw hasCode(err, UNAUTHORIZED) ? mongoError('MONGO_REFUSED', MAY_NOT_SAVE) : err;
        });
      return { kind: 'saved', rules: (await read()).rules };
    },
    { signal }
  );
}

// ── Checking a draft ──

const FIRST_DOCUMENTS = 20;
const LARGEST_CHUNK = 50_000;
/** A chunk that took less than this is followed by one twice as large. */
const QUICK_CHUNK_MS = 500;
/** The rules one query asks about. */
const PARTS_PER_QUERY = 50;
const MAX_PARTS = 500;
const EXPLAIN_MIN_MS = 5_000;
const MAX_SHOWN_BYTES = 64 * 1024;

interface Checking {
  readonly source: Collection;
  readonly run: MongoRun;
  /** `$nor` around the draft. */
  readonly breaks: Document;
  readonly deadline: number;
}

/** What a chunk of documents in `_id` order says. `last` is absent when there was no document. */
interface Chunk {
  readonly checked: number;
  readonly failing: number;
  readonly first: readonly MongoValue[];
  readonly last?: MongoValue;
}

const breaking = (validator: MongoObject): Document => ({
  $match: { $nor: [toBsonDocument(validator)] }
});

/** `$expr` compares over all types, where a plain `$gt` would only see ids of the same type. */
function chunkPipeline(breaks: Document, after: MongoValue | undefined, size: number): Document[] {
  return [
    ...(after ? [{ $match: { $expr: { $gt: ['$_id', { $literal: toBson(after) }] } } }] : []),
    { $sort: { _id: 1 } },
    { $limit: size },
    {
      $facet: {
        checked: [{ $group: { _id: null, count: { $sum: 1 }, last: { $last: '$_id' } } }],
        failing: [breaks, { $count: 'count' }],
        first: [breaks, { $limit: FIRST_DOCUMENTS }, { $project: { _id: 1 } }]
      }
    }
  ];
}

async function checkChunk(
  { source, run, breaks, deadline }: Checking,
  after: MongoValue | undefined,
  size: number
): Promise<Chunk | 'timedOut'> {
  const maxTimeMS = deadline - Date.now();
  if (maxTimeMS <= 0) return 'timedOut';
  try {
    const [raw] = await source
      .aggregate(chunkPipeline(breaks, after, size), { ...run.options(), maxTimeMS, raw: true })
      .toArray();
    const reply = readRaw(raw);
    const [checked] = facetOf(reply, 'checked');
    const [failing] = facetOf(reply, 'failing');
    return {
      checked: countIn(checked),
      failing: countIn(failing),
      first: facetOf(reply, 'first').map(idOf),
      ...(checked && { last: objectEntry(checked, 'last') })
    };
  } catch (err) {
    if (hasCode(err, TIME_LIMIT_EXCEEDED)) return 'timedOut';
    throw err;
  }
}

function facetOf(reply: MongoObject, name: string): MongoObject[] {
  const facet = objectEntry(reply, name);
  if (facet?.kind !== 'array') return [];
  return facet.items.flatMap(item => (item.kind === 'object' ? [item] : []));
}

function countIn(counted: MongoObject | undefined): number {
  const count = counted && objectEntry(counted, 'count');
  return count?.kind === 'int' || count?.kind === 'long' ? Number(count.text) : 0;
}

function idOf(document: MongoObject): MongoValue {
  const id = objectEntry(document, '_id');
  if (!id) throw new Error('The server gave a document without its _id.');
  return id;
}

function testValidator(
  adapter: MongoAdapter,
  { validatorEjson, ...target }: MongoTestValidatorRequest,
  signal: AbortSignal,
  budget: ValidatorTestBudget
): Promise<MongoValidatorTest> {
  const validator = checkedValidator(validatorEjson);
  return adapter.runStoppable(
    async (client, run): Promise<MongoValidatorTest> => {
      const { kind } = await readRules(client, run, target, client.readPreference);
      const unsupported = whyUnsupported(target, kind);
      if (unsupported) throw mongoError('MONGO_UNSUPPORTED', unsupported);
      const source = client.db(target.database).collection(target.collection);
      const total = await source.estimatedDocumentCount(run.options());
      const deadline = Date.now() + budget.maxTimeMs;
      const checking = { source, run, breaks: breaking(validator), deadline };
      const { first, ...counts } = await checkAll(checking, budget);
      return { ...counts, total, first: await explain(checking, validator, first) };
    },
    { signal }
  );
}

async function checkAll(
  checking: Checking,
  budget: ValidatorTestBudget
): Promise<Omit<MongoValidatorTest, 'total' | 'first'> & { readonly first: MongoValue[] }> {
  const first: MongoValue[] = [];
  let checked = 0;
  let failing = 0;
  let size = budget.firstChunk;
  let after: MongoValue | undefined;
  for (;;) {
    const wanted = Math.min(size, budget.documents - checked);
    if (wanted <= 0) return { checked, failing, first, endedBy: 'count' };
    const started = Date.now();
    const chunk = await checkChunk(checking, after, wanted);
    if (chunk === 'timedOut') return { checked, failing, first, endedBy: 'time' };
    checked += chunk.checked;
    failing += chunk.failing;
    first.push(...chunk.first.slice(0, FIRST_DOCUMENTS - first.length));
    if (chunk.checked < wanted) return { checked, failing, first };
    after = chunk.last;
    if (Date.now() - started < QUICK_CHUNK_MS) size = Math.min(2 * size, LARGEST_CHUNK);
  }
}

// ── Which rule a document breaks ──

/** The documents are an extra to the count: without them, or without their reasons, it still stands. */
async function explain(
  checking: Checking,
  validator: MongoObject,
  ids: readonly MongoValue[]
): Promise<MongoFailingDocument[]> {
  if (ids.length === 0) return [];
  const { source, run } = checking;
  const ofThese = { _id: { $in: ids.map(toBson) } };
  const deadline = Math.max(checking.deadline, Date.now() + EXPLAIN_MIN_MS);
  const read = async (pipeline: Document[]): Promise<MongoObject[]> => {
    const maxTimeMS = Math.max(1, deadline - Date.now());
    const options = { ...run.options(), maxTimeMS, raw: true };
    try {
      const found = await source.aggregate([{ $match: ofThese }, ...pipeline], options).toArray();
      return found.map(readRaw);
    } catch (err) {
      // An answer of the server. Anything else is a Stop or a lost connection.
      if (typeof (err as { code?: unknown }).code === 'number') return [];
      throw err;
    }
  };

  const shown = await read([
    { $match: { $expr: { $lte: [{ $bsonSize: '$$ROOT' }, MAX_SHOWN_BYTES] } } }
  ]);
  const documentOf = new Map(shown.map(found => [writeEjson(idOf(found)), writeEjson(found)]));

  const parts = validatorParts(validator);
  const failedOf = new Map<string, MongoFailedRule[]>();
  for (let at = 0; at < parts.length && parts.length <= MAX_PARTS; at += PARTS_PER_QUERY) {
    const asked = parts.slice(at, at + PARTS_PER_QUERY);
    const [reply = mongoObject()] = await read([{ $facet: partFacets(asked) }]);
    asked.forEach(({ path, rule }, index) => {
      for (const found of facetOf(reply, `p${index}`)) {
        const id = writeEjson(idOf(found));
        failedOf.set(id, [...(failedOf.get(id) ?? []), { path, rule }]);
      }
    });
  }
  return ids.map(id => {
    const idEjson = writeEjson(id);
    const documentEjson = documentOf.get(idEjson);
    return {
      idEjson,
      ...(documentEjson !== undefined && { documentEjson }),
      failed: failedOf.get(idEjson) ?? []
    };
  });
}

function partFacets(parts: readonly ValidatorPart[]): Document {
  return Object.fromEntries(
    parts.map(({ validator }, index) => [
      `p${index}`,
      [breaking(validator), { $project: { _id: 1 } }]
    ])
  );
}

export function createValidationOps(budget: ValidatorTestBudget = VALIDATOR_TEST_BUDGET) {
  return {
    'mongo.readValidator': {
      writes: false,
      run: (adapter, target, { signal }) => readValidator(adapter, target, signal)
    },
    'mongo.testValidator': {
      writes: false,
      run: (adapter, req, { signal }) => testValidator(adapter, req, signal, budget)
    },
    'mongo.setValidator': {
      writes: true,
      run: async (adapter, req, { signal }) => setValidator(adapter, req, signal)
    }
  } satisfies DialectWorkerOps<MongoAdapter>;
}

export const mongoValidationOps = createValidationOps();
