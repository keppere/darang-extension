// ──────────────────────────────────────────────
// mongoCommand.ts: one statement as data. The worker runs a `MongoCommand` and nothing else; the guard judges the same
// object. `options` holds only names listed in `COMMAND_OPTIONS`, in the shell's spelling.
// ──────────────────────────────────────────────

import type { MongoArray, MongoObject, MongoValue } from '../mongoValue';

interface OnCollection {
  readonly collection: string;
}

interface WithOptions {
  readonly options: MongoObject;
}

interface Filtered extends OnCollection, WithOptions {
  readonly filter: MongoObject;
}

/** Update operators, or an aggregation pipeline. */
export type MongoUpdate = MongoObject | MongoArray;

export type MongoExplainVerbosity = 'queryPlanner' | 'executionStats' | 'allPlansExecution';

export type MongoExplainableCommand =
  /** Cursor modifiers (`sort`, `limit`, …) and the projection are options. */
  | (Filtered & { readonly kind: 'find' })
  | (Filtered & { readonly kind: 'countDocuments' })
  | (Filtered & { readonly kind: 'distinct'; readonly field: string })
  /** Without a collection: `db.aggregate`, for stages such as `$currentOp`. */
  | (WithOptions & {
      readonly kind: 'aggregate';
      readonly collection?: string;
      readonly pipeline: MongoArray;
    });

export type MongoCommand =
  | MongoExplainableCommand
  | {
      readonly kind: 'explain';
      readonly verbosity: MongoExplainVerbosity;
      readonly command: MongoExplainableCommand;
    }
  | (Filtered & { readonly kind: 'findOne' | 'deleteOne' | 'deleteMany' | 'findOneAndDelete' })
  | (Filtered & {
      readonly kind: 'updateOne' | 'updateMany' | 'findOneAndUpdate';
      readonly update: MongoUpdate;
    })
  | (Filtered & {
      readonly kind: 'replaceOne' | 'findOneAndReplace';
      readonly replacement: MongoObject;
    })
  | (OnCollection & WithOptions & { readonly kind: 'estimatedDocumentCount' })
  | (OnCollection & WithOptions & { readonly kind: 'insertOne'; readonly document: MongoObject })
  | (OnCollection & WithOptions & { readonly kind: 'insertMany'; readonly documents: MongoArray })
  | (OnCollection & WithOptions & { readonly kind: 'bulkWrite'; readonly operations: MongoArray })
  | (OnCollection & WithOptions & { readonly kind: 'createIndex'; readonly keys: MongoObject })
  | (OnCollection & WithOptions & { readonly kind: 'createIndexes'; readonly keys: MongoArray })
  /** `index` is a name or a key pattern. */
  | (OnCollection & {
      readonly kind: 'dropIndex' | 'hideIndex' | 'unhideIndex';
      readonly index: MongoValue;
    })
  /** Without `indexes`: every index but the one on `_id`. */
  | (OnCollection & { readonly kind: 'dropIndexes'; readonly indexes?: MongoValue })
  | (OnCollection & { readonly kind: 'getIndexes' | 'drop' })
  | (OnCollection & {
      readonly kind: 'renameCollection';
      readonly to: string;
      readonly dropTarget: boolean;
    })
  | { readonly kind: 'runCommand' | 'adminCommand'; readonly command: MongoObject }
  | { readonly kind: 'getCollectionNames' | 'dropDatabase' }
  | (WithOptions & { readonly kind: 'getCollectionInfos'; readonly filter: MongoObject })
  | (OnCollection & WithOptions & { readonly kind: 'createCollection' })
  | (OnCollection &
      WithOptions & {
        readonly kind: 'createView';
        readonly source: string;
        readonly pipeline: MongoArray;
      })
  | { readonly kind: 'killOp'; readonly opId: MongoValue };

export type MongoCommandKind = MongoCommand['kind'];

type Single<Command, Kind> = Command extends { readonly kind: infer Own }
  ? Kind extends Own
    ? Command & { readonly kind: Kind }
    : never
  : never;

/** The commands of these kinds, one member of the union for each, so that a `switch` can rule them out one by one. */
export type MongoCommandOf<Kind extends MongoCommandKind> = Kind extends MongoCommandKind
  ? Single<MongoCommand, Kind>
  : never;

export type MongoOptionType =
  | 'object'
  | 'objects'
  | 'bool'
  | 'string'
  /** A whole number, zero or more. */
  | 'count'
  /** An index: its name or its key pattern. */
  | 'index'
  | 'before or after';

export type MongoOptionTypes = Readonly<Record<string, MongoOptionType>>;

const CURSOR = {
  sort: 'object',
  skip: 'count',
  hint: 'index',
  collation: 'object',
  min: 'object',
  max: 'object',
  maxTimeMS: 'count'
} as const satisfies MongoOptionTypes;

const WRITE = {
  collation: 'object',
  hint: 'index',
  let: 'object',
  writeConcern: 'object'
} as const satisfies MongoOptionTypes;

const UPDATE = {
  ...WRITE,
  upsert: 'bool',
  bypassDocumentValidation: 'bool'
} as const satisfies MongoOptionTypes;

const FIND_AND = {
  projection: 'object',
  sort: 'object',
  maxTimeMS: 'count'
} as const satisfies MongoOptionTypes;

/** The options each command accepts. The driver has more, some of them a second way to write (`out` on an aggregate). */
export const COMMAND_OPTIONS = {
  find: {
    projection: 'object',
    ...CURSOR,
    limit: 'count',
    batchSize: 'count',
    allowDiskUse: 'bool'
  },
  findOne: { projection: 'object', ...CURSOR },
  aggregate: {
    allowDiskUse: 'bool',
    batchSize: 'count',
    bypassDocumentValidation: 'bool',
    collation: 'object',
    hint: 'index',
    let: 'object',
    maxTimeMS: 'count'
  },
  countDocuments: {
    skip: 'count',
    limit: 'count',
    hint: 'index',
    collation: 'object',
    maxTimeMS: 'count'
  },
  estimatedDocumentCount: { maxTimeMS: 'count' },
  distinct: { collation: 'object', hint: 'index', maxTimeMS: 'count' },
  insertOne: { bypassDocumentValidation: 'bool', writeConcern: 'object' },
  insertMany: { ordered: 'bool', bypassDocumentValidation: 'bool', writeConcern: 'object' },
  updateOne: { ...UPDATE, arrayFilters: 'objects', sort: 'object' },
  updateMany: { ...UPDATE, arrayFilters: 'objects' },
  replaceOne: { ...UPDATE, sort: 'object' },
  deleteOne: WRITE,
  deleteMany: WRITE,
  findOneAndUpdate: {
    ...UPDATE,
    ...FIND_AND,
    arrayFilters: 'objects',
    returnDocument: 'before or after'
  },
  findOneAndReplace: { ...UPDATE, ...FIND_AND, returnDocument: 'before or after' },
  findOneAndDelete: { ...WRITE, ...FIND_AND },
  bulkWrite: {
    ordered: 'bool',
    bypassDocumentValidation: 'bool',
    let: 'object',
    writeConcern: 'object'
  },
  createIndex: {
    name: 'string',
    unique: 'bool',
    sparse: 'bool',
    hidden: 'bool',
    expireAfterSeconds: 'count',
    partialFilterExpression: 'object',
    collation: 'object',
    wildcardProjection: 'object',
    weights: 'object',
    default_language: 'string',
    language_override: 'string'
  },
  createIndexes: {
    unique: 'bool',
    sparse: 'bool',
    hidden: 'bool',
    expireAfterSeconds: 'count',
    partialFilterExpression: 'object',
    collation: 'object'
  },
  getCollectionInfos: { nameOnly: 'bool', authorizedCollections: 'bool' },
  createCollection: {
    capped: 'bool',
    size: 'count',
    max: 'count',
    validator: 'object',
    validationLevel: 'string',
    validationAction: 'string',
    collation: 'object',
    timeseries: 'object',
    expireAfterSeconds: 'count',
    clusteredIndex: 'object',
    changeStreamPreAndPostImages: 'object'
  },
  createView: { collation: 'object' }
} as const satisfies Partial<Record<MongoCommandKind, MongoOptionTypes>>;

export type MongoCommandWithOptions = keyof typeof COMMAND_OPTIONS;

/** The `bulkWrite` operations, with the fields each one must have. */
export const BULK_OPERATIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['insertOne', ['document']],
  ['updateOne', ['filter', 'update']],
  ['updateMany', ['filter', 'update']],
  ['replaceOne', ['filter', 'replacement']],
  ['deleteOne', ['filter']],
  ['deleteMany', ['filter']]
]);
