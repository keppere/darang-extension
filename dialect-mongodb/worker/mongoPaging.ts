// ──────────────────────────────────────────────
// mongoPaging.ts: how a page goes on where the last one ended, and whether an index gives the order asked for.
//
// In `_id` order the next page starts at an index bound, not at a filter: `$gt` matches only values of the same type, so a
// collection with numbers and texts in `_id` would lose the texts. Any other order counts the documents to skip, which holds
// only if documents with the same sort value keep their places from one page to the next.
// ──────────────────────────────────────────────

import { sameCollation } from '@ext/dialect-mongodb/shared/indexOps';
import { writeEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import {
  mongoObject,
  objectEntry,
  type MongoEntry,
  type MongoObject,
  type MongoValue
} from '@ext/dialect-mongodb/shared/mongoValue';
import type { ExplainPlan } from '@ext/dialect-mongodb/shared/explainPlan';
import type { MongoPageStart } from '@ext/dialect-mongodb/shared/ops';

export type SortDirection = 1 | -1;

export interface PageOrder {
  readonly filter?: MongoObject;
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
  if (projection?.entries.some(([name]) => name.startsWith('_id.'))) return false;
  const id = projection && objectEntry(projection, '_id');
  if (!id) return true;
  return id.kind === 'bool' ? id.value : !!numberOf(id);
}

/** Whether the filter searches a text, or by distance: the server then uses an index of its own choice. */
export function searchOf(filter: MongoValue | undefined): 'text' | 'near' | undefined {
  if (filter?.kind === 'array') return firstSearch(filter.items);
  if (filter?.kind !== 'object') return undefined;
  for (const [name] of filter.entries) {
    if (name === '$text') return 'text';
    if (name === '$near' || name === '$nearSphere') return 'near';
  }
  return firstSearch(filter.entries.map(([, value]) => value));
}

function firstSearch(values: readonly MongoValue[]): ReturnType<typeof searchOf> {
  for (const value of values) {
    const search = searchOf(value);
    if (search) return search;
  }
  return undefined;
}

/**
 * The direction in which a page can go on from its last `_id`, or undefined when it must count. Without a sort, documents
 * come in `_id` order. `hasIdIndex` is false for a view and a time series.
 */
export function idOrder(order: PageOrder, hasIdIndex: boolean): SortDirection | undefined {
  // The bound is compared under the index's own collation, which another one would not match.
  if (!hasIdIndex || order.collation || !keepsId(order.projection)) return undefined;
  if (searchOf(order.filter)) return undefined;
  const entries = order.sort?.entries ?? [];
  if (entries.length === 0) return 1;
  return entries.length === 1 && entries[0][0] === '_id' ? directionOf(entries[0][1]) : undefined;
}

const ASCENDING: MongoValue = { kind: 'int', text: '1' };

export interface SkipOrder {
  readonly kind: 'collection' | 'view' | 'timeseries';
  readonly hasIdIndex: boolean;
  /** Each shard answers at its own pace, so only a full order is the same every time. */
  readonly isSharded: boolean;
  /** Of a time series. */
  readonly timeField?: string;
  /** The server sorts by itself, so one more key costs nothing and makes the order exact. */
  readonly needsId: boolean;
}

/** The sort for pages that count what to skip: the one asked for, made exact by `_id` where that takes no index away. */
export function skipSort(
  { filter, sort, collation }: PageOrder,
  { kind, hasIdIndex, isSharded, timeField, needsId }: SkipOrder
): MongoObject | undefined {
  const search = searchOf(filter);
  // The server keeps a time series in the order of time.
  const isInTimeOrder = (field: string) => field === timeField && !isSharded;
  const byTime: MongoEntry[] = timeField === undefined ? [] : [[timeField, ASCENDING]];
  const wanted = sort?.entries.length ? sort.entries : search ? [] : byTime;
  if (wanted.length === 0) {
    // The nearest come first, which any sort would undo.
    if (search === 'near') return undefined;
    if (search === 'text' || kind === 'view') return mongoObject([['_id', ASCENDING]]);
    // The index on _id cannot give the order of another collation.
    const isFree = hasIdIndex && !collation;
    return isFree || isSharded ? mongoObject([['_id', ASCENDING]]) : undefined;
  }
  if (wanted.some(([field]) => field === '_id' || field === '$natural')) return sort;
  const isExtraKeyFree =
    needsId || kind === 'view' || (kind === 'timeseries' && !isInTimeOrder(wanted[0][0]));
  return mongoObject(isExtraKeyFree ? [...wanted, ['_id', ASCENDING]] : wanted);
}

// ── Telling one _id from another ──

/** `10`, `1E1` and `10.0` as the same text: digits without zeros at the end, and an exponent. */
function numberKey(digits: bigint, exponent: number): string {
  if (digits === 0n) return '0';
  let left = digits;
  let power = exponent;
  while (left % 10n === 0n) {
    left /= 10n;
    power++;
  }
  return `${left}e${power}`;
}

/** Exact, as the server compares: 0.1 as a double is not 0.1 as a decimal. */
function doubleKey(value: number): string {
  let whole = value;
  let halvings = 0;
  while (!Number.isInteger(whole)) {
    whole *= 2;
    halvings++;
  }
  return numberKey(BigInt(whole) * 5n ** BigInt(halvings), -halvings);
}

function decimalKey(text: string): string {
  const [, sign, whole, fraction = '', exponent = '0'] =
    /^([+-]?)(\d*)\.?(\d*)(?:E([+-]?\d+))?$/i.exec(text) ?? [];
  if (whole === undefined) return text.replace('+', '');
  const digits = BigInt(`${whole}${fraction}` || '0');
  return numberKey(sign === '-' ? -digits : digits, Number(exponent) - fraction.length);
}

/** An `_id` as text that is the same for two the server treats as equal: numbers of any type with the same value. */
export function idKey(id: MongoValue): string {
  switch (id.kind) {
    case 'int':
    case 'long':
      return `n:${numberKey(BigInt(id.text), 0)}`;
    case 'double': {
      const value = Number(id.text);
      return `n:${Number.isFinite(value) ? doubleKey(value) : String(value)}`;
    }
    case 'decimal':
      return `n:${decimalKey(id.text)}`;
    case 'object':
      return JSON.stringify(id.entries.map(([name, value]) => [name, idKey(value)]));
    default:
      return writeEjson(id);
  }
}

export interface ListedIndex {
  readonly name: string;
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

/**
 * The indexes that have the order, forwards or backwards. Judged from the index list, not from a plan, so an index on an
 * array field can prove it wrong.
 */
function indexesInOrder(
  indexes: readonly ListedIndex[],
  sort: MongoObject,
  { filter, collation }: PageOrder
): ListedIndex[] {
  const pinned = pinnedFields(filter ?? mongoObject());
  return indexes.filter(
    index =>
      !index.isHidden &&
      !index.isSparse &&
      !index.isPartial &&
      sameCollation(index.collation, collation) &&
      ([1, -1] as const).some(flip => givesOrder(index, sort, pinned, flip))
  );
}

export interface SortSource {
  /**
   * The index every page of this sort must read from. Documents with the same sort value stand in the order of the index
   * they come from, and the server may choose another one for each page.
   */
  readonly hint?: string;
  /** Without such an index, `_id` as the last key keeps documents with the same sort value in place. */
  readonly needsId: boolean;
  /** No index has the order. */
  readonly sortsInMemory: boolean;
  /** The index the earlier pages came from is gone: what they counted says nothing about this order. */
  readonly hasNewOrder: boolean;
}

/**
 * The index that the server itself reads the order from, or undefined when it sorts. With a filter it often sorts although
 * an index has the order: another one finds the few documents, where this one would read the whole collection.
 */
export function plannedIndex({ root }: ExplainPlan): string | undefined {
  const names = new Set<string>();
  const pending = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.stage === 'SORT' || node.flags.includes('inMemorySort')) return undefined;
    if (node.indexName !== undefined) names.add(node.indexName);
    pending.push(...node.children);
  }
  return names.size === 1 ? [...names][0] : undefined;
}

/** Where the order of a sorted page comes from. `indexes` is undefined when they could not be listed. */
export function sortSource(
  indexes: readonly ListedIndex[] | undefined,
  order: PageOrder,
  start: MongoPageStart | undefined
): SortSource {
  const { filter, sort } = order;
  const none = { needsId: false, sortsInMemory: false, hasNewOrder: false };
  const inMemory = { ...none, needsId: true, sortsInMemory: true };
  if (!sort?.entries.length || sort.entries[0][0] === '$natural') return none;
  if (searchOf(filter)) return inMemory;
  const suited = indexesInOrder(indexes ?? [], sort, order);
  if (sort.entries.some(([field]) => field === '_id')) {
    return indexes && suited.length === 0 ? inMemory : none;
  }
  const isLaterPage = start?.kind === 'skip';
  const earlier = isLaterPage ? start.index : undefined;
  const kept = suited.find(({ name }) => name === earlier);
  const hasNewOrder = earlier !== undefined && !kept;
  // The pages before this one were sorted with `_id`, also when an index has been made since.
  const chosen = isLaterPage && !hasNewOrder ? kept : suited[0];
  return {
    ...(chosen ? { hint: chosen.name } : {}),
    needsId: !chosen,
    sortsInMemory: suited.length === 0,
    hasNewOrder
  };
}
