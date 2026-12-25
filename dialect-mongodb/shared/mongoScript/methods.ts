// ──────────────────────────────────────────────
// methods.ts: the methods a statement may call, each reading its own arguments into a `MongoCommand`.
// ──────────────────────────────────────────────

import { mongoObject, objectEntry, withEntry, type MongoValue } from '../mongoValue';
import type { ArgumentReader } from './argumentReader';
import type { MongoCommand } from './mongoCommand';
import { refuse } from './scriptError';

type CollectionMethod = (collection: string, args: ArgumentReader) => MongoCommand;
type DatabaseMethod = (args: ArgumentReader) => MongoCommand;

/** `find(filter, projection, options)`: the projection becomes an option. */
function readFind(
  kind: 'find' | 'findOne',
  collection: string,
  args: ArgumentReader
): MongoCommand {
  const filter = args.optionalObject('the filter');
  const projection = args.optionalValue('the projection as an object', ['object']);
  const options = args.options(kind);
  if (projection && objectEntry(options, 'projection')) {
    refuse(args.call, 'The projection is there twice: as an argument and in the options');
  }
  return {
    kind,
    collection,
    filter,
    options: projection ? mongoObject([['projection', projection], ...options.entries]) : options
  };
}

const INDEX_KINDS = ['string', 'object'] as const;

function readIndex(args: ArgumentReader): MongoValue {
  return args.value('an index name or its key pattern', INDEX_KINDS);
}

/** In a `Map`, so that `constructor` or `toString` are unknown methods like any other. */
export const COLLECTION_METHODS: ReadonlyMap<string, CollectionMethod> = new Map<
  string,
  CollectionMethod
>([
  ['find', (collection, args) => readFind('find', collection, args)],
  ['findOne', (collection, args) => readFind('findOne', collection, args)],
  [
    'aggregate',
    (collection, args) => ({
      kind: 'aggregate',
      collection,
      pipeline: args.objects('the pipeline'),
      options: args.options('aggregate')
    })
  ],
  [
    'countDocuments',
    (collection, args) => ({
      kind: 'countDocuments',
      collection,
      filter: args.optionalObject('the filter'),
      options: args.options('countDocuments')
    })
  ],
  [
    'estimatedDocumentCount',
    (collection, args) => ({
      kind: 'estimatedDocumentCount',
      collection,
      options: args.options('estimatedDocumentCount')
    })
  ],
  [
    'distinct',
    (collection, args) => ({
      kind: 'distinct',
      collection,
      field: args.string('the field'),
      filter: args.optionalObject('the filter'),
      options: args.options('distinct')
    })
  ],
  [
    'insertOne',
    (collection, args) => ({
      kind: 'insertOne',
      collection,
      document: args.object('the document'),
      options: args.options('insertOne')
    })
  ],
  [
    'insertMany',
    (collection, args) => ({
      kind: 'insertMany',
      collection,
      documents: args.objects('the documents'),
      options: args.options('insertMany')
    })
  ],
  ...(['updateOne', 'updateMany', 'findOneAndUpdate'] as const).map(
    (kind): [string, CollectionMethod] => [
      kind,
      (collection, args) => ({
        kind,
        collection,
        filter: args.object('the filter'),
        update: args.update(),
        options: args.options(kind)
      })
    ]
  ),
  ...(['replaceOne', 'findOneAndReplace'] as const).map((kind): [string, CollectionMethod] => [
    kind,
    (collection, args) => ({
      kind,
      collection,
      filter: args.object('the filter'),
      replacement: args.replacement(),
      options: args.options(kind)
    })
  ]),
  ...(['deleteOne', 'deleteMany', 'findOneAndDelete'] as const).map(
    (kind): [string, CollectionMethod] => [
      kind,
      (collection, args) => ({
        kind,
        collection,
        filter: args.object('the filter'),
        options: args.options(kind)
      })
    ]
  ),
  [
    'bulkWrite',
    (collection, args) => ({
      kind: 'bulkWrite',
      collection,
      operations: args.bulkOperations(),
      options: args.options('bulkWrite')
    })
  ],
  [
    'createIndex',
    (collection, args) => ({
      kind: 'createIndex',
      collection,
      keys: args.object('the key pattern'),
      options: args.options('createIndex')
    })
  ],
  [
    'createIndexes',
    (collection, args) => ({
      kind: 'createIndexes',
      collection,
      keys: args.objects('the key patterns'),
      options: args.options('createIndexes')
    })
  ],
  ...(['dropIndex', 'hideIndex', 'unhideIndex'] as const).map(
    (kind): [string, CollectionMethod] => [
      kind,
      (collection, args) => ({ kind, collection, index: readIndex(args) })
    ]
  ),
  [
    'dropIndexes',
    (collection, args) => {
      const indexes = args.optionalValue('index names or a key pattern', [...INDEX_KINDS, 'array']);
      return { kind: 'dropIndexes', collection, ...(indexes ? { indexes } : {}) };
    }
  ],
  ['getIndexes', collection => ({ kind: 'getIndexes', collection })],
  ['drop', collection => ({ kind: 'drop', collection })],
  [
    'renameCollection',
    (collection, args) => ({
      kind: 'renameCollection',
      collection,
      to: args.collectionName('the new name'),
      dropTarget: args.optionalBool('true or false for dropTarget')
    })
  ]
]);

export const DATABASE_METHODS: ReadonlyMap<string, DatabaseMethod> = new Map<
  string,
  DatabaseMethod
>([
  [
    'aggregate',
    args => ({
      kind: 'aggregate',
      pipeline: args.objects('the pipeline'),
      options: args.options('aggregate')
    })
  ],
  ...(['runCommand', 'adminCommand'] as const).map((kind): [string, DatabaseMethod] => [
    kind,
    args => ({ kind, command: args.command() })
  ]),
  ['getCollectionNames', () => ({ kind: 'getCollectionNames' })],
  [
    'getCollectionInfos',
    args => ({
      kind: 'getCollectionInfos',
      filter: args.optionalObject('the filter'),
      options: args.options('getCollectionInfos')
    })
  ],
  [
    'createCollection',
    args => ({
      kind: 'createCollection',
      collection: args.collectionName('the name'),
      options: args.options('createCollection')
    })
  ],
  [
    'createView',
    args => ({
      kind: 'createView',
      collection: args.collectionName('the name'),
      source: args.collectionName('the source collection'),
      pipeline: args.objects('the pipeline'),
      options: args.options('createView')
    })
  ],
  ['dropDatabase', () => ({ kind: 'dropDatabase' })],
  [
    'killOp',
    args => ({ kind: 'killOp', opId: args.value('an operation id', ['int', 'double', 'string']) })
  ]
]);

/** What to write instead of a method people know from older shells or from scripts. */
export const METHOD_HINTS: ReadonlyMap<string, string> = new Map([
  ['count', 'Use countDocuments(filter) or estimatedDocumentCount().'],
  ['insert', 'Use insertOne or insertMany.'],
  ['save', 'Use insertOne or replaceOne.'],
  ['update', 'Use updateOne, updateMany or replaceOne.'],
  ['remove', 'Use deleteOne or deleteMany.'],
  ['findAndModify', 'Use findOneAndUpdate, findOneAndReplace or findOneAndDelete.'],
  ['ensureIndex', 'Use createIndex.'],
  ['stats', 'Use db.runCommand({ collStats: "…" }) or db.runCommand({ dbStats: 1 }).'],
  ['currentOp', 'Use db.adminCommand({ currentOp: 1 }).'],
  ['serverStatus', 'Use db.runCommand({ serverStatus: 1 }).'],
  ['forEach', 'Functions are not supported.'],
  ['map', 'Functions are not supported.']
]);

/** Cursor calls that change nothing here: results are always read into the grid. */
export const IGNORED_MODIFIERS: ReadonlySet<string> = new Set(['toArray', 'pretty']);

/** Adds what a cursor modifier sets. The last call of the same modifier wins, as in mongosh. */
export function withModifier(
  command: Extract<MongoCommand, { kind: 'find' }>,
  name: string,
  value: MongoValue
): MongoCommand & { kind: 'find' } {
  return { ...command, options: withEntry(command.options, name, value) };
}

/** Names mongosh takes for a member of `db` itself, so `db.<name>` cannot mean a collection. */
export function isDatabaseMember(name: string): boolean {
  return name in Object.prototype || name === 'getCollection' || DATABASE_METHODS.has(name);
}
