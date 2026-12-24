// ──────────────────────────────────────────────
// indexOps.ts: what the index ops take and give, and an index as the server describes it, read into what the Indexes
// tab shows.
// ──────────────────────────────────────────────

import { sameMongoValue, writeEjson } from './mongoEjson';
import { shellText } from './mongoShellText';
import { mongoObject, objectEntry, type MongoObject, type MongoValue } from './mongoValue';
import type { MongoCollectionTarget } from './ops';

const ID_INDEX = '_id_';

export const INDEX_KEY_KINDS = ['asc', 'desc', 'text', '2dsphere', '2d', 'hashed'] as const;
export type IndexKeyKind = (typeof INDEX_KEY_KINDS)[number];

/** The longest time to live the server takes. */
export const MAX_EXPIRE_SECONDS = 2_147_483_647;

export interface MongoIndexKey {
  readonly field: string;
  /** `1`, `-1`, `text`, `hashed`… */
  readonly direction: string;
}

export interface MongoIndexUse {
  readonly operations: number;
  /** Milliseconds since 1970: a server counts from its last start. */
  readonly sinceMs?: number;
}

export interface MongoIndex {
  readonly name: string;
  readonly keys: readonly MongoIndexKey[];
  readonly isUnique: boolean;
  readonly isSparse: boolean;
  readonly isHidden: boolean;
  readonly isBuilding: boolean;
  readonly expireAfterSeconds?: number;
  readonly partialFilterEjson?: string;
  readonly collationEjson?: string;
  /** What else the server says about it, in shell syntax: `wildcardProjection`, `weights`, `bits`… */
  readonly otherOptions?: string;
  /** Why it can be neither hidden nor dropped. */
  readonly protection?: string;
  readonly sizeBytes?: number;
  readonly use?: MongoIndexUse;
}

export interface MongoListIndexesResult {
  readonly indexes: readonly MongoIndex[];
  /** Why no index has a size, or a use. */
  readonly sizeUnavailable?: string;
  readonly useUnavailable?: string;
  /** Why this connection may not change indexes; absent when it may. */
  readonly changeRefusal?: string;
}

export interface MongoNewIndexKey {
  /** A path; `$**`, alone or at its end, stands for all the fields below it. */
  readonly field: string;
  readonly kind: IndexKeyKind;
}

export interface MongoCreateIndexRequest extends MongoCollectionTarget {
  readonly keys: readonly MongoNewIndexKey[];
  /** Absent: made from the keys, as every MongoDB tool does. */
  readonly name?: string;
  readonly isUnique: boolean;
  readonly isSparse: boolean;
  readonly isHidden: boolean;
  readonly expireAfterSeconds?: number;
  readonly partialFilterEjson?: string;
  readonly collationEjson?: string;
}

export interface MongoCreateIndexResult {
  readonly name: string;
  /** The same index was there already, so nothing was built. */
  readonly existed: boolean;
}

export interface MongoDropIndexResult {
  /** Someone else dropped it before. Servers since 9.0 do not tell. */
  readonly wasGone: boolean;
}

export interface MongoIndexTarget extends MongoCollectionTarget {
  readonly index: string;
}

export interface MongoSetIndexHiddenRequest extends MongoIndexTarget {
  readonly isHidden: boolean;
}

/** What the server calls each kind of key. */
export function indexKeyValue(kind: IndexKeyKind): number | string {
  if (kind === 'asc') return 1;
  return kind === 'desc' ? -1 : kind;
}

export function defaultIndexName(keys: readonly MongoNewIndexKey[]): string {
  return keys.map(({ field, kind }) => `${field}_${indexKeyValue(kind)}`).join('_');
}

/** The locale alone would miss `strength`; the server fills in the options that were left out, so compare those given. */
export function sameCollation(
  index: MongoObject | undefined,
  wanted: MongoObject | undefined
): boolean {
  if (!index || !wanted) return index === wanted;
  return wanted.entries.every(([name, value]) => sameMongoValue(objectEntry(index, name), value));
}

/** Why an index can be neither hidden nor dropped, from its name alone. */
export function indexNameProtection(name: string): string | undefined {
  if (name === ID_INDEX) return 'Every collection needs its index on _id.';
  // The server takes this name for every index of the collection.
  return name === '*' ? 'An index cannot be called "*".' : undefined;
}

// ── Reading ──

/** The options that have a place of their own in `MongoIndex`, or that say nothing to a person. */
const SHOWN_ELSEWHERE: ReadonlySet<string> = new Set([
  'v',
  'ns',
  'key',
  'name',
  'unique',
  'sparse',
  'hidden',
  'clustered',
  'expireAfterSeconds',
  'partialFilterExpression',
  'collation',
  'textIndexVersion',
  '2dsphereIndexVersion'
]);

/** An index from what `listIndexes` says about it. Its size and its use come from elsewhere. */
export function readIndexDescription(description: MongoObject): MongoIndex {
  const option = (name: string) => objectEntry(description, name);
  const name = textOf(option('name')) ?? '';
  const others = description.entries.filter(([key]) => !SHOWN_ELSEWHERE.has(key));
  const expireAfterSeconds = numberOf(option('expireAfterSeconds'));
  const partialFilter = option('partialFilterExpression');
  const collation = option('collation');
  const protection = isTrue(option('clustered'))
    ? 'The collection itself is ordered by this index.'
    : indexNameProtection(name);
  return {
    name,
    keys: indexKeys(option('key'), option('weights')),
    isUnique: isTrue(option('unique')),
    isSparse: isTrue(option('sparse')),
    isHidden: isTrue(option('hidden')),
    isBuilding: false,
    ...(expireAfterSeconds !== undefined && { expireAfterSeconds }),
    ...(partialFilter && { partialFilterEjson: writeEjson(partialFilter) }),
    ...(collation && { collationEjson: writeEjson(collation) }),
    ...(others.length > 0 && { otherOptions: shellText(mongoObject(others)) }),
    ...(protection && { protection })
  };
}

/** A text index names its fields in `weights`; its key has two internal names in their place. */
function indexKeys(key: MongoValue | undefined, weights: MongoValue | undefined): MongoIndexKey[] {
  return entriesOf(key).flatMap(([field, value]): MongoIndexKey[] => {
    if (field === '_ftsx') return [];
    if (field === '_fts') {
      return entriesOf(weights).map(([weighted]) => ({ field: weighted, direction: 'text' }));
    }
    const direction = textOf(value) ?? numberOf(value) ?? shellText(value);
    return [{ field, direction: String(direction) }];
  });
}

function entriesOf(value: MongoValue | undefined): MongoObject['entries'] {
  return value?.kind === 'object' ? value.entries : [];
}

function textOf(value: MongoValue | undefined): string | undefined {
  return value?.kind === 'string' ? value.value : undefined;
}

export function numberOf(value: MongoValue | undefined): number | undefined {
  return value?.kind === 'int' || value?.kind === 'long' || value?.kind === 'double'
    ? Number(value.text)
    : undefined;
}

/** Old tools wrote these flags as numbers. */
function isTrue(value: MongoValue | undefined): boolean {
  return value?.kind === 'bool' ? value.value : (numberOf(value) ?? 0) !== 0;
}
