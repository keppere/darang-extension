// ──────────────────────────────────────────────
// mongoPaging.ts: how a page goes on where the last one ended, and whether an index gives the order asked for.
//
// In `_id` order the next page starts at an index bound, not at a filter: `$gt` matches only values of the same type, so a
// collection with numbers and texts in `_id` would lose the texts. Any other order counts the documents to skip.
// ──────────────────────────────────────────────

import { sameMongoValue } from '@ext/dialect-mongodb/shared/mongoEjson';
import {
  objectEntry,
  type MongoObject,
  type MongoValue
} from '@ext/dialect-mongodb/shared/mongoValue';

export type SortDirection = 1 | -1;

export interface PageOrder {
  readonly sort?: MongoObject;
  readonly projection?: MongoObject;
  readonly collation?: MongoObject;
}

function numberOf(value: MongoValue | undefined): number | undefined {
  const isNumber = value?.kind === 'int' || value?.kind === 'long' || value?.kind === 'double';
  return isNumber ? Number(value.text) : undefined;
}

function directionOf(value: MongoValue | undefined): SortDirection | undefined {
  const number = numberOf(value);
  return number === 1 || number === -1 ? number : undefined;
}

/** Whether the documents still carry the collection's own `_id`: it can be left out or replaced by an expression. */
function keepsId(projection: MongoObject | undefined): boolean {
  const id = projection && objectEntry(projection, '_id');
  if (!id) return true;
  return id.kind === 'bool' ? id.value : !!numberOf(id);
}

/**
 * The direction in which a page can go on from its last `_id`, or undefined when it must count. Without a sort, documents
 * come in `_id` order. `hasIdIndex` is false for a view and a time series.
 */
export function idOrder(order: PageOrder, hasIdIndex: boolean): SortDirection | undefined {
  // The bound is compared under the index's own collation, which another one would not match.
  if (!hasIdIndex || order.collation || !keepsId(order.projection)) return undefined;
  const entries = order.sort?.entries ?? [];
  if (entries.length === 0) return 1;
  return entries.length === 1 && entries[0][0] === '_id' ? directionOf(entries[0][1]) : undefined;
}

export interface ListedIndex {
  readonly key: MongoObject;
  readonly isHidden?: boolean;
  readonly isSparse?: boolean;
  readonly isPartial?: boolean;
  readonly collation?: MongoObject;
}

/** The fields the filter pins to one value: an index may start with them and still give the order of the rest. */
function pinnedFields(filter: MongoObject): ReadonlySet<string> {
  const pinned = new Set<string>();
  for (const [key, value] of filter.entries) {
    if (key.startsWith('$') || value.kind === 'regex' || value.kind === 'array') continue;
    const isOperator =
      value.kind === 'object' && value.entries.some(([name]) => name.startsWith('$'));
    const isEquality =
      value.kind === 'object' && value.entries.length === 1 && value.entries[0][0] === '$eq';
    if (!isOperator || isEquality) pinned.add(key);
  }
  return pinned;
}

function givesOrder(
  index: ListedIndex,
  sort: MongoObject,
  pinned: ReadonlySet<string>,
  flip: SortDirection
): boolean {
  let at = 0;
  for (const [field, direction] of index.key.entries) {
    if (at === sort.entries.length) return true;
    const [wantedField, wanted] = sort.entries[at];
    const given = directionOf(direction);
    if (!given) return false;
    if (field === wantedField && given * flip === directionOf(wanted)) at++;
    else if (!pinned.has(field)) return false;
  }
  return at === sort.entries.length;
}

/** The locale alone would miss `strength`; the server fills in the options that were left out, so compare those given. */
function sameCollation(index: MongoObject | undefined, wanted: MongoObject | undefined): boolean {
  if (!index || !wanted) return index === wanted;
  return wanted.entries.every(([name, value]) => sameMongoValue(objectEntry(index, name), value));
}

/**
 * Whether the server has to sort in memory: no index has the order, forwards or backwards. Judged from the index list, not
 * from a plan, so an index on an array field or a very selective filter can prove it wrong.
 */
export function sortsInMemory(
  indexes: readonly ListedIndex[],
  filter: MongoObject,
  sort: MongoObject | undefined,
  collation: MongoObject | undefined
): boolean {
  if (!sort || sort.entries.length === 0 || sort.entries[0][0] === '$natural') return false;
  const pinned = pinnedFields(filter);
  return !indexes.some(
    index =>
      !index.isHidden &&
      !index.isSparse &&
      !index.isPartial &&
      sameCollation(index.collation, collation) &&
      ([1, -1] as const).some(flip => givesOrder(index, sort, pinned, flip))
  );
}
