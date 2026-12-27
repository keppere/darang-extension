// ──────────────────────────────────────────────
// searchIndexOps.ts: what the ops for Search and Vector Search indexes take and give, and such an index as the server
// describes it. The server builds them after it has answered, so each has a status.
// ──────────────────────────────────────────────

import { numberOf } from './indexOps';
import { writeEjson } from './mongoEjson';
import { objectEntry, type MongoObject, type MongoValue } from './mongoValue';
import type { MongoCollectionTarget } from './ops';

export const SEARCH_INDEX_KINDS = ['search', 'vectorSearch'] as const;
export type SearchIndexKind = (typeof SEARCH_INDEX_KINDS)[number];

export interface MongoSearchIndex {
  readonly name: string;
  readonly kind: SearchIndexKind;
  /** The server's word: `PENDING`, `BUILDING`, `READY`, `STALE`, `FAILED`, `DELETING`… */
  readonly status: string;
  /** Also true while a changed index is built again: the old one answers until then. */
  readonly isQueryable: boolean;
  readonly definitionEjson: string;
  readonly documentCount?: number;
  /** What the server says about a build that failed. */
  readonly message?: string;
}

export type MongoListSearchIndexesResult = (
  | {
      /** The server has no Search, or this user may not ask. */
      readonly kind: 'absent';
    }
  | { readonly kind: 'listed'; readonly indexes: readonly MongoSearchIndex[] }
) & {
  /** Why this connection may not change anything; absent when it may. */
  readonly changeRefusal?: string;
};

export interface MongoSearchIndexTarget extends MongoCollectionTarget {
  readonly index: string;
}

export interface MongoCreateSearchIndexRequest extends MongoSearchIndexTarget {
  readonly kind: SearchIndexKind;
  readonly definitionEjson: string;
}

export interface MongoUpdateSearchIndexRequest extends MongoSearchIndexTarget {
  readonly definitionEjson: string;
  /** The definition the change was made from: one that someone else has changed since is not written over. */
  readonly previousEjson: string;
}

/** `done`: the server took it; the build itself goes on. `unknown`: it may have taken it. */
export type MongoSearchIndexOutcome =
  { readonly kind: 'done' } | { readonly kind: 'failed' | 'unknown'; readonly message: string };

/** `gone`: someone else dropped it before. */
export type MongoDropSearchIndexOutcome = MongoSearchIndexOutcome | { readonly kind: 'gone' };

/** What a query uses when it names no index. */
export const DEFAULT_SEARCH_INDEX = 'default';

/** The status changes by itself, so it is worth reading again. */
const CHANGING: ReadonlySet<string> = new Set(['PENDING', 'BUILDING', 'DELETING']);

export function isSearchIndexChanging({ status }: Pick<MongoSearchIndex, 'status'>): boolean {
  return CHANGING.has(status);
}

const textOf = (value: MongoValue | undefined) =>
  value?.kind === 'string' ? value.value : undefined;

const entryOf = (value: MongoValue | undefined, key: string) =>
  value?.kind === 'object' ? objectEntry(value, key) : undefined;

/** One document of `$listSearchIndexes`. Not every server gives a type, a count or details. */
export function readSearchIndex(description: MongoObject): MongoSearchIndex {
  const definition = objectEntry(description, 'latestDefinition');
  const queryable = objectEntry(description, 'queryable');
  const documentCount = numberOf(objectEntry(description, 'numDocs'));
  const message = failureOf(description);
  return {
    name: textOf(objectEntry(description, 'name')) ?? '',
    kind: kindOf(objectEntry(description, 'type'), definition),
    status: textOf(objectEntry(description, 'status')) ?? '',
    isQueryable: queryable?.kind === 'bool' && queryable.value,
    definitionEjson: definition ? writeEjson(definition) : '{}',
    ...(documentCount !== undefined && { documentCount }),
    ...(message !== undefined && { message })
  };
}

/** Only the definition of a vector index has a list of fields. */
function kindOf(type: MongoValue | undefined, definition: MongoValue | undefined): SearchIndexKind {
  const named = SEARCH_INDEX_KINDS.find(kind => kind === textOf(type));
  return named ?? (entryOf(definition, 'fields')?.kind === 'array' ? 'vectorSearch' : 'search');
}

/** Each server that holds the index has its own details, and in them the index in use and the one being built. */
function failureOf(description: MongoObject): string | undefined {
  const details = objectEntry(description, 'statusDetail');
  const parts = (details?.kind === 'array' ? details.items : []).flatMap(detail => [
    detail,
    entryOf(detail, 'mainIndex'),
    entryOf(detail, 'stagedIndex')
  ]);
  const messages = [description, ...parts].flatMap(part => textOf(entryOf(part, 'message')) ?? []);
  return messages.length > 0 ? [...new Set(messages)].join(' ') : undefined;
}
