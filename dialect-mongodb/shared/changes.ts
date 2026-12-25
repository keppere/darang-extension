// ──────────────────────────────────────────────
// changes.ts: the stream `mongo.changes`, the live changes of a collection or a whole database. Every item that says how
// far the stream has come carries a position, from which another stream goes on without losing or repeating a change.
// ──────────────────────────────────────────────

import type { DialectStreamPortHandoff } from '@host/shared/dialects';
import { mongoArray, mongoObject, type MongoObject } from './mongoValue';
import { guardMongoCommand, type MongoGuardVerdict } from './mongoGuard';
import {
  optionalText,
  requestBoolean,
  requestList,
  requestName,
  requestOneOf,
  requestRecord
} from './ops';

export const MONGO_CHANGES_PORT_EVENT = 'mongodb:changes-port' as const;

/** An update also stands for a document that was replaced as a whole. */
export const MONGO_CHANGE_KINDS = ['insert', 'update', 'delete'] as const;
export type MongoChangeKind = (typeof MONGO_CHANGE_KINDS)[number];

export interface MongoChangesRequest {
  readonly database: string;
  /** Absent for every collection of the database. */
  readonly collection?: string;
  /** Changes of documents to send. What happens to the collection itself always comes. */
  readonly kinds: readonly MongoChangeKind[];
  /** On the server's change event, as in `{ "fullDocument.status": "open" }`. */
  readonly filterEjson?: string;
  /** Reads the whole document after each update, which costs the server one more read. */
  readonly withDocuments: boolean;
  /** Goes on from here instead of starting now. */
  readonly positionEjson?: string;
}

/** What is not sent when it is too large to show. */
export type MongoChangePart = 'update' | 'document' | 'before';

export interface MongoChange {
  /** The server's name: `insert`, `update`, `replace`, `delete`, `drop`, `rename`… */
  readonly operation: string;
  /** Milliseconds since 1970, by the server's clock. */
  readonly at: number;
  readonly collection?: string;
  readonly renamedTo?: string;
  /** `_id` and the shard key. */
  readonly keyEjson?: string;
  /** `updatedFields`, `removedFields` and `truncatedArrays`. */
  readonly updateEjson?: string;
  /** For an update as it was read afterwards, so it may hold later changes too. */
  readonly documentEjson?: string;
  /** Only where the collection keeps the documents from before a change. */
  readonly beforeEjson?: string;
  readonly tooLarge?: readonly MongoChangePart[];
}

export type MongoChangesItem =
  | { readonly kind: 'change'; readonly change: MongoChange; readonly positionEjson: string }
  /** The server answers, and has read this far. */
  | {
      readonly kind: 'watching';
      readonly positionEjson?: string;
      /** A router holds a change back until every shard has got as far. */
      readonly isSharded: boolean;
    }
  | { readonly kind: 'reconnecting'; readonly message: string }
  /** The collection or database is gone or has another name, so nothing more can come. */
  | { readonly kind: 'over' };

declare module '@host/shared/dialects/ops' {
  interface DialectStreams {
    'mongo.changes': { req: MongoChangesRequest; item: MongoChangesItem };
  }
}

declare module '@shared/types/ipc.events' {
  interface IpcEvents {
    'mongodb:changes-port': DialectStreamPortHandoff;
  }
}

/** Whether the filter may run, by the rules for the pipeline it becomes part of. */
export function changesFilterVerdict(filter: MongoObject): MongoGuardVerdict {
  return guardMongoCommand({
    kind: 'aggregate',
    collection: '',
    pipeline: mongoArray([mongoObject([['$match', filter]])]),
    options: mongoObject()
  });
}

export function parseChangesRequest(value: unknown): MongoChangesRequest {
  const r = requestRecord(value);
  return {
    database: requestName(r.database, 'database'),
    ...(r.collection !== undefined && { collection: requestName(r.collection, 'collection') }),
    kinds: requestList(r.kinds, 'kinds', MONGO_CHANGE_KINDS.length, kind =>
      requestOneOf(kind, MONGO_CHANGE_KINDS, 'a change')
    ),
    filterEjson: optionalText(r.filterEjson, 'filterEjson'),
    withDocuments: requestBoolean(r.withDocuments, 'withDocuments'),
    positionEjson: optionalText(r.positionEjson, 'positionEjson')
  };
}
