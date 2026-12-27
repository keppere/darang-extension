// ──────────────────────────────────────────────
// The MongoDB pack's dialect ops and the checks main runs on their requests before they reach the worker.
//
// BSON values cross as canonical EJSON text (`mongoEjson.ts`): fields named `…Ejson` hold one value, `documentEjson` and
// `keyEjson` an object. The worker builds every filter and update itself, from what the window loaded and changed.
// ──────────────────────────────────────────────

import { isRecord } from '@shared/utils/guards';
import { parseExportQuery } from './transfer/ops';
import {
  EXPLAIN_MODES,
  FILTERED_WRITES,
  type MongoExplainedQuery,
  type MongoExplainRequest,
  type MongoExplainResult
} from './explainOps';
import {
  INDEX_KEY_KINDS,
  MAX_EXPIRE_SECONDS,
  type MongoCreateIndexRequest,
  type MongoCreateIndexResult,
  type MongoDropIndexResult,
  type MongoIndexTarget,
  type MongoListIndexesResult,
  type MongoNewIndexKey,
  type MongoSetIndexHiddenRequest
} from './indexOps';
import type {
  MongoPreviewOutcome,
  MongoPreviewPipelineRequest,
  MongoRunPipelineOutcome,
  MongoRunPipelineRequest
} from './pipelineOps';
import {
  SEARCH_INDEX_KINDS,
  type MongoCreateSearchIndexRequest,
  type MongoListSearchIndexesResult,
  type MongoDropSearchIndexOutcome,
  type MongoSearchIndexOutcome,
  type MongoSearchIndexTarget,
  type MongoUpdateSearchIndexRequest
} from './searchIndexOps';
import {
  MAX_CAPPED_DOCUMENTS,
  TIME_SERIES_GRANULARITIES,
  type MongoAnalyseSchemaRequest,
  type MongoCollectionDefinition,
  type MongoCreateCollectionRequest,
  type MongoDone,
  type MongoRenameCollectionRequest,
  type MongoSchemaAnalysis
} from './schemaOps';
import {
  VALIDATION_ACTIONS,
  VALIDATION_LEVELS,
  type MongoSetValidatorRequest,
  type MongoSetValidatorResult,
  type MongoTestValidatorRequest,
  type MongoValidation,
  type MongoValidationRules,
  type MongoValidatorTest
} from './validationOps';
import {
  TOPOLOGY_LIST_MAX,
  type MongoShardDataRequest,
  type MongoShardDataResult,
  type MongoTopology,
  type MongoTopologyRequest,
  type TopologyPart
} from './topologyOps';
import {
  MAX_SLOW_MS,
  SERVER_LOGS,
  SLOW_OPERATION_ORDERS,
  type MongoDatabaseInsights,
  type MongoDatabaseRequest,
  type MongoKillOpRequest,
  type MongoKillOpResult,
  type MongoOperationsResult,
  type MongoServerLogRequest,
  type MongoServerLogResult,
  type MongoServerStatusRequest,
  type MongoSetProfilingRequest,
  type MongoSetProfilingResult,
  type MongoSlowOperationsRequest,
  type MongoSlowOperationsResult,
  type ServerSample
} from './insightsOps';

export interface MongoCollectionTarget {
  readonly database: string;
  readonly collection: string;
}

// ── Reading ──

/** Where a page starts: after a document in `_id` order, or past a number of documents in any other order. */
export type MongoPageStart =
  | { readonly kind: 'after'; readonly idEjson: string }
  /** `index` is the one the pages before this one came from; without it they were in an exact order. */
  | { readonly kind: 'skip'; readonly skip: number; readonly index?: string };

export interface MongoFindPageRequest extends MongoCollectionTarget {
  readonly filterEjson?: string;
  readonly projectionEjson?: string;
  readonly sortEjson?: string;
  readonly collationEjson?: string;
  readonly limit: number;
  readonly start?: MongoPageStart;
  readonly maxTimeMs?: number;
}

export type MongoPageDocument =
  | { readonly kind: 'document'; readonly documentEjson: string; readonly byteLength: number }
  /** Too large to send with a page. `keyEjson` has `_id` and the shard key; `mongo.readDocument` loads the rest. */
  | { readonly kind: 'stub'; readonly keyEjson: string; readonly byteLength: number };

export interface MongoMissingCollection {
  readonly source?: string;
}

export interface MongoFindPageResult {
  readonly documents: readonly MongoPageDocument[];
  /** Absent on the last page. A page may be shorter than `limit` and still have a next one: pages are capped in bytes. */
  readonly next?: MongoPageStart;
  /** True when no index gives the requested order, so the server sorts in memory. */
  readonly sortsInMemory: boolean;
  /** The index of the earlier pages is gone and the order with it, so this is the first page, not the one asked for. */
  readonly isFirstPageAgain?: boolean;
  /** Of an empty page: the collection does not exist, or `source` does not, which the view reads. */
  readonly missing?: MongoMissingCollection;
}

export interface MongoReadDocumentRequest extends MongoCollectionTarget {
  readonly keyEjson: string;
}

export interface MongoReadDocumentResult {
  /** Absent when the document is gone. */
  readonly documentEjson?: string;
}

export interface MongoCountRequest extends MongoCollectionTarget {
  /** Absent: the collection's own estimate, which is instant. */
  readonly filterEjson?: string;
  /** For a count with a filter: the one the page was read with, or the numbers could differ. */
  readonly collationEjson?: string;
  readonly maxTimeMs?: number;
}

export interface MongoCountResult {
  readonly count: number;
  readonly isEstimate: boolean;
}

export interface MongoCollectionInfo {
  readonly kind: 'collection' | 'view' | 'timeseries';
  readonly isCapped: boolean;
  /** Field names of the shard key, on a sharded collection. */
  readonly shardKey?: readonly string[];
  /** Why its documents cannot be edited here, a read-only connection included; absent when they can. */
  readonly editRefusal?: string;
  /** Why no document can be added; absent when one can, as in a capped collection. */
  readonly insertRefusal?: string;
  /** Whether several edits can be saved all or nothing: a replica set or a sharded cluster. */
  readonly hasTransactions: boolean;
  /** The connection turned off the question before a dangerous query. The window does not know its options. */
  readonly runsUnasked?: boolean;
  /** `validator`, `collation`, `viewOn`, `pipeline` and the rest, as the server lists them. */
  readonly optionsEjson: string;
}

// ── Writing ──

/** A field by its names from the top; a number is a place in an array. */
export type MongoWirePath = readonly (string | number)[];

export type MongoWireFieldEdit =
  | { readonly kind: 'set'; readonly path: MongoWirePath; readonly valueEjson: string }
  | { readonly kind: 'unset'; readonly path: MongoWirePath }
  | { readonly kind: 'rename'; readonly path: MongoWirePath; readonly name: string };

export type MongoDocumentChange =
  | { readonly kind: 'fields'; readonly edits: readonly MongoWireFieldEdit[] }
  | { readonly kind: 'replace'; readonly documentEjson: string };

export interface MongoDocumentEdit {
  /** The whole document as it was loaded. */
  readonly loadedEjson: string;
  readonly change: MongoDocumentChange;
}

export interface MongoApplyEditsRequest extends MongoCollectionTarget {
  readonly edits: readonly MongoDocumentEdit[];
  /** In one transaction; refused where `hasTransactions` is false. */
  readonly allOrNothing: boolean;
}

export interface MongoInsertDocumentsRequest extends MongoCollectionTarget {
  readonly documentEjsons: readonly string[];
  readonly allOrNothing: boolean;
}

export type MongoDeleteTarget =
  | { readonly kind: 'document'; readonly documentEjson: string }
  /** By its key alone, without comparing it: only after the user confirmed that. */
  | { readonly kind: 'uncompared'; readonly keyEjson: string };

export interface MongoDeleteDocumentsRequest extends MongoCollectionTarget {
  readonly targets: readonly MongoDeleteTarget[];
  readonly allOrNothing: boolean;
}

export type MongoWriteOutcome =
  /** `documentEjson` is the document as it is now; absent after a delete, or when it could not be read again. */
  | { readonly kind: 'done'; readonly documentEjson?: string }
  | { readonly kind: 'unchanged' }
  /** Someone else changed it since it was loaded; `documentEjson` is what is there now. */
  | { readonly kind: 'conflict'; readonly documentEjson: string }
  | { readonly kind: 'gone' }
  /** Too large to compare: ask the user, then delete it as `uncompared`. */
  | { readonly kind: 'needsConfirmation'; readonly reason: string }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'failed'; readonly message: string }
  /** The server may or may not have written it: the answer never came. */
  | { readonly kind: 'unknown'; readonly message: string }
  /** Not tried, or undone, because another one of an all-or-nothing save did not go through. */
  | { readonly kind: 'notSaved' };

export interface MongoWriteResult {
  /** One per edit, document or target, in the request's order. */
  readonly outcomes: readonly MongoWriteOutcome[];
}

declare module '@host/shared/dialects/ops' {
  interface DialectOps {
    'mongo.findPage': { req: MongoFindPageRequest; res: MongoFindPageResult };
    'mongo.readDocument': { req: MongoReadDocumentRequest; res: MongoReadDocumentResult };
    'mongo.count': { req: MongoCountRequest; res: MongoCountResult };
    'mongo.collectionInfo': { req: MongoCollectionTarget; res: MongoCollectionInfo };
    'mongo.applyEdits': { req: MongoApplyEditsRequest; res: MongoWriteResult };
    'mongo.insertDocuments': { req: MongoInsertDocumentsRequest; res: MongoWriteResult };
    'mongo.deleteDocuments': { req: MongoDeleteDocumentsRequest; res: MongoWriteResult };
    'mongo.analyseSchema': { req: MongoAnalyseSchemaRequest; res: MongoSchemaAnalysis };
    'mongo.createCollection': { req: MongoCreateCollectionRequest; res: MongoDone };
    'mongo.renameCollection': { req: MongoRenameCollectionRequest; res: MongoDone };
    'mongo.dropCollection': { req: MongoCollectionTarget; res: MongoDone };
    'mongo.listIndexes': { req: MongoCollectionTarget; res: MongoListIndexesResult };
    'mongo.createIndex': { req: MongoCreateIndexRequest; res: MongoCreateIndexResult };
    'mongo.setIndexHidden': { req: MongoSetIndexHiddenRequest; res: MongoDone };
    'mongo.dropIndex': { req: MongoIndexTarget; res: MongoDropIndexResult };
    'mongo.listSearchIndexes': { req: MongoCollectionTarget; res: MongoListSearchIndexesResult };
    'mongo.createSearchIndex': { req: MongoCreateSearchIndexRequest; res: MongoSearchIndexOutcome };
    'mongo.updateSearchIndex': { req: MongoUpdateSearchIndexRequest; res: MongoSearchIndexOutcome };
    'mongo.dropSearchIndex': { req: MongoSearchIndexTarget; res: MongoDropSearchIndexOutcome };
    'mongo.previewPipeline': { req: MongoPreviewPipelineRequest; res: MongoPreviewOutcome };
    'mongo.runPipeline': { req: MongoRunPipelineRequest; res: MongoRunPipelineOutcome };
    'mongo.readValidator': { req: MongoCollectionTarget; res: MongoValidation };
    'mongo.testValidator': { req: MongoTestValidatorRequest; res: MongoValidatorTest };
    'mongo.setValidator': { req: MongoSetValidatorRequest; res: MongoSetValidatorResult };
    'mongo.topology': { req: MongoTopologyRequest; res: MongoTopology };
    'mongo.shardData': { req: MongoShardDataRequest; res: MongoShardDataResult };
    'mongo.explain': { req: MongoExplainRequest; res: MongoExplainResult };
    'mongo.serverStatus': { req: MongoServerStatusRequest; res: TopologyPart<ServerSample> };
    'mongo.databaseInsights': { req: MongoDatabaseRequest; res: MongoDatabaseInsights };
    'mongo.currentOp': { req: MongoServerStatusRequest; res: MongoOperationsResult };
    'mongo.killOp': { req: MongoKillOpRequest; res: MongoKillOpResult };
    'mongo.slowOperations': { req: MongoSlowOperationsRequest; res: MongoSlowOperationsResult };
    'mongo.setProfiling': { req: MongoSetProfilingRequest; res: MongoSetProfilingResult };
    'mongo.serverLog': { req: MongoServerLogRequest; res: MongoServerLogResult };
  }
}

// ── Checks in main ──

export const MONGO_PAGE_LIMIT_MAX = 1_000;
export const MONGO_WRITE_BATCH_MAX = 1_000;
export const MONGO_MAX_TIME_MS = 60 * 60 * 1_000;
/** A 16 MB document can take several times that as EJSON. */
const MAX_EJSON_LENGTH = 64 * 1024 * 1024;
const MAX_NAME_LENGTH = 1_024;
const MAX_PATH_LENGTH = 200;

export function invalidMongoRequest(what: string): Error {
  return Object.assign(new Error(`Invalid MongoDB request: ${what}.`), { code: 'EINVAL' });
}

export function requestRecord(value: unknown, what = 'the request'): Record<string, unknown> {
  if (!isRecord(value)) throw invalidMongoRequest(`${what} must be an object`);
  return value;
}

export function requestText(value: unknown, what: string, max = MAX_EJSON_LENGTH): string {
  if (typeof value !== 'string' || value.length > max)
    throw invalidMongoRequest(`${what} must be text`);
  return value;
}

export function optionalText(value: unknown, what: string): string | undefined {
  return value === undefined ? undefined : requestText(value, what);
}

export function requestInteger(value: unknown, min: number, max: number, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalidMongoRequest(`${what} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

export function requestBoolean(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') throw invalidMongoRequest(`${what} must be true or false`);
  return value;
}

export function requestList<T>(
  value: unknown,
  what: string,
  max: number,
  read: (item: unknown) => T
): T[] {
  if (!Array.isArray(value) || value.length > max) {
    throw invalidMongoRequest(`${what} must be a list of at most ${max}`);
  }
  return value.map(read);
}

export function requestName(value: unknown, what: string): string {
  const name = requestText(value, what, MAX_NAME_LENGTH);
  if (name === '' || name.includes('\0')) throw invalidMongoRequest(`${what} is not a valid name`);
  return name;
}

export function parseCollectionTarget(value: unknown): MongoCollectionTarget {
  const r = requestRecord(value);
  return {
    database: requestName(r.database, 'database'),
    collection: requestName(r.collection, 'collection')
  };
}

function optionalMaxTime(value: unknown): { maxTimeMs?: number } {
  if (value === undefined) return {};
  return { maxTimeMs: requestInteger(value, 1, MONGO_MAX_TIME_MS, 'maxTimeMs') };
}

function parsePageStart(value: unknown): MongoPageStart {
  const r = requestRecord(value, 'start');
  if (r.kind === 'after') return { kind: 'after', idEjson: requestText(r.idEjson, 'idEjson') };
  if (r.kind === 'skip') {
    const index = optionalText(r.index, 'index');
    return {
      kind: 'skip',
      skip: requestInteger(r.skip, 0, Number.MAX_SAFE_INTEGER, 'skip'),
      ...(index !== undefined && { index })
    };
  }
  throw invalidMongoRequest('start is of no known kind');
}

function parseFindPage(value: unknown): MongoFindPageRequest {
  const r = requestRecord(value);
  return {
    ...parseCollectionTarget(r),
    filterEjson: optionalText(r.filterEjson, 'filterEjson'),
    projectionEjson: optionalText(r.projectionEjson, 'projectionEjson'),
    sortEjson: optionalText(r.sortEjson, 'sortEjson'),
    collationEjson: optionalText(r.collationEjson, 'collationEjson'),
    limit: requestInteger(r.limit, 1, MONGO_PAGE_LIMIT_MAX, 'limit'),
    ...(r.start !== undefined && { start: parsePageStart(r.start) }),
    ...optionalMaxTime(r.maxTimeMs)
  };
}

function parseReadDocument(value: unknown): MongoReadDocumentRequest {
  const r = requestRecord(value);
  return { ...parseCollectionTarget(r), keyEjson: requestText(r.keyEjson, 'keyEjson') };
}

function parseCount(value: unknown): MongoCountRequest {
  const r = requestRecord(value);
  return {
    ...parseCollectionTarget(r),
    filterEjson: optionalText(r.filterEjson, 'filterEjson'),
    collationEjson: optionalText(r.collationEjson, 'collationEjson'),
    ...optionalMaxTime(r.maxTimeMs)
  };
}

function parsePath(value: unknown): MongoWirePath {
  return requestList(value, 'path', MAX_PATH_LENGTH, step => {
    if (typeof step === 'string') return step;
    return requestInteger(step, 0, Number.MAX_SAFE_INTEGER, 'an array position');
  });
}

function parseFieldEdit(value: unknown): MongoWireFieldEdit {
  const r = requestRecord(value, 'an edit');
  const path = parsePath(r.path);
  switch (r.kind) {
    case 'set':
      return { kind: 'set', path, valueEjson: requestText(r.valueEjson, 'valueEjson') };
    case 'unset':
      return { kind: 'unset', path };
    case 'rename':
      return { kind: 'rename', path, name: requestText(r.name, 'name') };
    default:
      throw invalidMongoRequest('an edit is of no known kind');
  }
}

function parseDocumentEdit(value: unknown): MongoDocumentEdit {
  const r = requestRecord(value, 'an edit');
  const change = requestRecord(r.change, 'change');
  const loadedEjson = requestText(r.loadedEjson, 'loadedEjson');
  if (change.kind === 'replace') {
    const documentEjson = requestText(change.documentEjson, 'documentEjson');
    return { loadedEjson, change: { kind: 'replace', documentEjson } };
  }
  if (change.kind !== 'fields') throw invalidMongoRequest('change is of no known kind');
  const edits = requestList(change.edits, 'edits', MONGO_WRITE_BATCH_MAX, parseFieldEdit);
  return { loadedEjson, change: { kind: 'fields', edits } };
}

function parseApplyEdits(value: unknown): MongoApplyEditsRequest {
  const r = requestRecord(value);
  return {
    ...parseCollectionTarget(r),
    edits: requestList(r.edits, 'edits', MONGO_WRITE_BATCH_MAX, parseDocumentEdit),
    allOrNothing: requestBoolean(r.allOrNothing, 'allOrNothing')
  };
}

function parseInsertDocuments(value: unknown): MongoInsertDocumentsRequest {
  const r = requestRecord(value);
  return {
    ...parseCollectionTarget(r),
    documentEjsons: requestList(r.documentEjsons, 'documentEjsons', MONGO_WRITE_BATCH_MAX, text =>
      requestText(text, 'a document')
    ),
    allOrNothing: requestBoolean(r.allOrNothing, 'allOrNothing')
  };
}

function parseDeleteTarget(value: unknown): MongoDeleteTarget {
  const r = requestRecord(value, 'a target');
  if (r.kind === 'document') {
    return { kind: 'document', documentEjson: requestText(r.documentEjson, 'documentEjson') };
  }
  if (r.kind === 'uncompared') {
    return { kind: 'uncompared', keyEjson: requestText(r.keyEjson, 'keyEjson') };
  }
  throw invalidMongoRequest('a target is of no known kind');
}

function parseDeleteDocuments(value: unknown): MongoDeleteDocumentsRequest {
  const r = requestRecord(value);
  return {
    ...parseCollectionTarget(r),
    targets: requestList(r.targets, 'targets', MONGO_WRITE_BATCH_MAX, parseDeleteTarget),
    allOrNothing: requestBoolean(r.allOrNothing, 'allOrNothing')
  };
}

// ── Schema, collections and indexes ──

const COMPOUND_INDEX_MAX_KEYS = 32;

/** The value, or absent: a request leaves out what the user did not fill in. */
function optional<T>(value: unknown, read: (value: unknown) => T): T | undefined {
  return value === undefined ? undefined : read(value);
}

export function requestOneOf<T extends string>(
  value: unknown,
  choices: readonly T[],
  what: string
): T {
  const choice = choices.find(known => known === value);
  if (choice === undefined) throw invalidMongoRequest(`${what} is of no known kind`);
  return choice;
}

const parseSeconds = (value: unknown) =>
  requestInteger(value, 0, MAX_EXPIRE_SECONDS, 'expireAfterSeconds');

function parseAnalyseSchema(value: unknown): MongoAnalyseSchemaRequest {
  const r = requestRecord(value);
  return {
    ...parseCollectionTarget(r),
    budget: requestOneOf(r.budget, ['small', 'full'], 'budget')
  };
}

function parseCollectionDefinition(value: unknown): MongoCollectionDefinition {
  const r = requestRecord(value, 'definition');
  switch (r.kind) {
    case 'plain':
      return { kind: 'plain' };
    case 'capped':
      return {
        kind: 'capped',
        sizeBytes: requestInteger(r.sizeBytes, 1, Number.MAX_SAFE_INTEGER, 'sizeBytes'),
        maxDocuments: optional(r.maxDocuments, max =>
          requestInteger(max, 1, MAX_CAPPED_DOCUMENTS, 'maxDocuments')
        )
      };
    case 'timeseries':
      return {
        kind: 'timeseries',
        timeField: requestName(r.timeField, 'timeField'),
        metaField: optional(r.metaField, field => requestName(field, 'metaField')),
        granularity: optional(r.granularity, granularity =>
          requestOneOf(granularity, TIME_SERIES_GRANULARITIES, 'granularity')
        ),
        expireAfterSeconds: optional(r.expireAfterSeconds, parseSeconds)
      };
    case 'view':
      return {
        kind: 'view',
        source: requestName(r.source, 'source'),
        pipelineEjson: requestText(r.pipelineEjson, 'pipelineEjson')
      };
    default:
      throw invalidMongoRequest('definition is of no known kind');
  }
}

function parseCreateCollection(value: unknown): MongoCreateCollectionRequest {
  const r = requestRecord(value);
  return { ...parseCollectionTarget(r), definition: parseCollectionDefinition(r.definition) };
}

function parseRenameCollection(value: unknown): MongoRenameCollectionRequest {
  const r = requestRecord(value);
  return { ...parseCollectionTarget(r), newName: requestName(r.newName, 'newName') };
}

function parseNewIndexKey(value: unknown): MongoNewIndexKey {
  const r = requestRecord(value, 'a key');
  return {
    field: requestName(r.field, 'field'),
    kind: requestOneOf(r.kind, INDEX_KEY_KINDS, 'a key')
  };
}

function parseCreateIndex(value: unknown): MongoCreateIndexRequest {
  const r = requestRecord(value);
  const keys = requestList(r.keys, 'keys', COMPOUND_INDEX_MAX_KEYS, parseNewIndexKey);
  if (keys.length === 0) throw invalidMongoRequest('an index needs a key');
  return {
    ...parseCollectionTarget(r),
    keys,
    name: optional(r.name, name => requestName(name, 'name')),
    isUnique: requestBoolean(r.isUnique, 'isUnique'),
    isSparse: requestBoolean(r.isSparse, 'isSparse'),
    isHidden: requestBoolean(r.isHidden, 'isHidden'),
    expireAfterSeconds: optional(r.expireAfterSeconds, parseSeconds),
    partialFilterEjson: optionalText(r.partialFilterEjson, 'partialFilterEjson'),
    collationEjson: optionalText(r.collationEjson, 'collationEjson')
  };
}

/** `*` stands for every index in the server's own command, so it is no name here. */
function parseIndexTarget(value: unknown): MongoIndexTarget {
  const r = requestRecord(value);
  const index = requestName(r.index, 'index');
  if (index === '*') throw invalidMongoRequest('index is not a valid name');
  return { ...parseCollectionTarget(r), index };
}

function parseSearchIndexTarget(value: unknown): MongoSearchIndexTarget {
  const r = requestRecord(value);
  return { ...parseCollectionTarget(r), index: requestName(r.index, 'index') };
}

function parseCreateSearchIndex(value: unknown): MongoCreateSearchIndexRequest {
  const r = requestRecord(value);
  return {
    ...parseSearchIndexTarget(r),
    kind: requestOneOf(r.kind, SEARCH_INDEX_KINDS, 'kind'),
    definitionEjson: requestText(r.definitionEjson, 'definitionEjson')
  };
}

function parseUpdateSearchIndex(value: unknown): MongoUpdateSearchIndexRequest {
  const r = requestRecord(value);
  return {
    ...parseSearchIndexTarget(r),
    definitionEjson: requestText(r.definitionEjson, 'definitionEjson'),
    previousEjson: requestText(r.previousEjson, 'previousEjson')
  };
}

function parseSetIndexHidden(value: unknown): MongoSetIndexHiddenRequest {
  const r = requestRecord(value);
  return { ...parseIndexTarget(r), isHidden: requestBoolean(r.isHidden, 'isHidden') };
}

// ── Pipelines ──

function parsePreviewPipeline(value: unknown): MongoPreviewPipelineRequest {
  const r = requestRecord(value);
  return {
    ...parseCollectionTarget(r),
    pipelineEjson: requestText(r.pipelineEjson, 'pipelineEjson')
  };
}

function parseRunPipeline(value: unknown): MongoRunPipelineRequest {
  const r = requestRecord(value);
  return { ...parsePreviewPipeline(r), isConfirmed: requestBoolean(r.isConfirmed, 'isConfirmed') };
}

// ── Validation ──

function parseValidationRules(value: unknown): MongoValidationRules {
  const r = requestRecord(value, 'rules');
  return {
    validatorEjson: optionalText(r.validatorEjson, 'validatorEjson'),
    level: requestOneOf(r.level, VALIDATION_LEVELS, 'level'),
    action: requestOneOf(r.action, VALIDATION_ACTIONS, 'action')
  };
}

function parseSetValidator(value: unknown): MongoSetValidatorRequest {
  const r = requestRecord(value);
  return {
    ...parseCollectionTarget(r),
    loaded: parseValidationRules(r.loaded),
    rules: parseValidationRules(r.rules)
  };
}

function parseTestValidator(value: unknown): MongoTestValidatorRequest {
  const r = requestRecord(value);
  return {
    ...parseCollectionTarget(r),
    validatorEjson: requestText(r.validatorEjson, 'validatorEjson')
  };
}

// ── Topology ──

/** For an op that asks for nothing in particular. */
function parseNothing(value: unknown): MongoTopologyRequest {
  requestRecord(value);
  return {};
}

function parseShardData(value: unknown): MongoShardDataRequest {
  const { collections } = requestRecord(value);
  return {
    collections: requestList(collections, 'collections', TOPOLOGY_LIST_MAX, parseCollectionTarget)
  };
}

// ── Explain ──

function parseExplainedQuery(value: unknown): MongoExplainedQuery {
  const r = requestRecord(value, 'query');
  const optionsEjson = requestText(r.optionsEjson, 'optionsEjson');
  if (r.kind === 'aggregate') {
    return {
      kind: r.kind,
      collection: optional(r.collection, name => requestName(name, 'collection')),
      pipelineEjson: requestText(r.pipelineEjson, 'pipelineEjson'),
      optionsEjson
    };
  }
  const query = {
    collection: requestName(r.collection, 'collection'),
    filterEjson: requestText(r.filterEjson, 'filterEjson'),
    optionsEjson
  };
  switch (r.kind) {
    case 'find': {
      const filterOf = optional(r.filterOf, write =>
        requestOneOf(write, FILTERED_WRITES, 'filterOf')
      );
      return { kind: r.kind, ...query, filterOf };
    }
    case 'countDocuments':
      return { kind: r.kind, ...query };
    case 'distinct':
      return { kind: r.kind, ...query, field: requestText(r.field, 'field', MAX_NAME_LENGTH) };
    default:
      throw invalidMongoRequest('query is of no known kind');
  }
}

function parseExplain(value: unknown): MongoExplainRequest {
  const r = requestRecord(value);
  return {
    database: requestName(r.database, 'database'),
    query: parseExplainedQuery(r.query),
    mode: requestOneOf(r.mode, EXPLAIN_MODES, 'mode'),
    confirmed: requestBoolean(r.confirmed, 'confirmed')
  };
}

// ── Insights, and Logs & Queries ──

function parseDatabase(value: unknown): MongoDatabaseRequest {
  return { database: requestName(requestRecord(value).database, 'database') };
}

/** `4711`, or `shard1:4711`. The number is negative once the server has counted past 2^31. */
const OPERATION_ID_RE = /^(?:[^:\0]+:)?-?\d{1,15}$/;

function parseKillOp(value: unknown): MongoKillOpRequest {
  const opId = requestText(requestRecord(value).opId, 'opId', MAX_NAME_LENGTH);
  if (!OPERATION_ID_RE.test(opId)) throw invalidMongoRequest('opId is not the id of an operation');
  return { opId };
}

function parseSlowOperations(value: unknown): MongoSlowOperationsRequest {
  const { order } = requestRecord(value);
  return { ...parseDatabase(value), order: requestOneOf(order, SLOW_OPERATION_ORDERS, 'order') };
}

function parseSetProfiling(value: unknown): MongoSetProfilingRequest {
  const slowMs = optional(requestRecord(value).slowMs, ms =>
    requestInteger(ms, 0, MAX_SLOW_MS, 'slowMs')
  );
  return { ...parseDatabase(value), ...(slowMs !== undefined && { slowMs }) };
}

function parseServerLog(value: unknown): MongoServerLogRequest {
  const { log, onlyProblems } = requestRecord(value);
  return {
    log: requestOneOf(log, SERVER_LOGS, 'log'),
    onlyProblems: requestBoolean(onlyProblems, 'onlyProblems')
  };
}

/**
 * Every op the window may call through `mongodb:call`, with its check. A new op is added here, to `DialectOps` and to
 * the worker's table.
 */
export const MONGO_REQUEST_PARSERS = {
  'mongo.findPage': parseFindPage,
  'mongo.readDocument': parseReadDocument,
  'mongo.count': parseCount,
  'mongo.collectionInfo': parseCollectionTarget,
  'mongo.applyEdits': parseApplyEdits,
  'mongo.insertDocuments': parseInsertDocuments,
  'mongo.deleteDocuments': parseDeleteDocuments,
  // Called late, because that module uses the checks above.
  'mongo.exportSample': (value: unknown) => parseExportQuery(value),
  'mongo.analyseSchema': parseAnalyseSchema,
  'mongo.createCollection': parseCreateCollection,
  'mongo.renameCollection': parseRenameCollection,
  'mongo.dropCollection': parseCollectionTarget,
  'mongo.listIndexes': parseCollectionTarget,
  'mongo.createIndex': parseCreateIndex,
  'mongo.setIndexHidden': parseSetIndexHidden,
  'mongo.dropIndex': parseIndexTarget,
  'mongo.listSearchIndexes': parseCollectionTarget,
  'mongo.createSearchIndex': parseCreateSearchIndex,
  'mongo.updateSearchIndex': parseUpdateSearchIndex,
  'mongo.dropSearchIndex': parseSearchIndexTarget,
  'mongo.previewPipeline': parsePreviewPipeline,
  'mongo.runPipeline': parseRunPipeline,
  'mongo.readValidator': parseCollectionTarget,
  'mongo.testValidator': parseTestValidator,
  'mongo.setValidator': parseSetValidator,
  'mongo.topology': parseNothing,
  'mongo.shardData': parseShardData,
  'mongo.serverStatus': parseNothing,
  'mongo.databaseInsights': parseDatabase,
  'mongo.currentOp': parseNothing,
  'mongo.killOp': parseKillOp,
  'mongo.slowOperations': parseSlowOperations,
  'mongo.setProfiling': parseSetProfiling,
  'mongo.serverLog': parseServerLog,
  'mongo.explain': parseExplain
} as const;

export type MongoOpId = keyof typeof MONGO_REQUEST_PARSERS;

export function isMongoOpId(value: unknown): value is MongoOpId {
  return typeof value === 'string' && Object.hasOwn(MONGO_REQUEST_PARSERS, value);
}
