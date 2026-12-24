// ──────────────────────────────────────────────
// indexSuggestion.ts: an index for one query, by the rule equality, sort, range: first the fields compared with one value,
// then the order, then the ranges. No suggestion is better than a wrong one, so each part of a filter is either
// known to be served by such an index, named as left out, or a reason to suggest nothing.
// ──────────────────────────────────────────────

import { explainedCommand, type MongoExplainedQuery } from './explainOps';
import type { ExplainNode, ExplainPlan } from './explainPlan';
import {
  defaultIndexName,
  sameCollation,
  type MongoIndex,
  type MongoNewIndexKey
} from './indexOps';
import { readEjsonObject, writeEjson } from './mongoEjson';
import type { MongoExplainableCommand } from './mongoScript';
import { mongoObject, objectEntry, type MongoObject, type MongoValue } from './mongoValue';
import type { MongoCollectionInfo } from './ops';

export type SuggestedKeyRole = 'equality' | 'list' | 'sort' | 'range' | 'distinct';

export interface SuggestedKey extends MongoNewIndexKey {
  readonly role: SuggestedKeyRole;
}

/** A part of the filter that the index does nothing for. */
export interface LeftOutPart {
  readonly part: string;
  readonly reason: string;
}

export type IndexSuggestion =
  | {
      readonly kind: 'index';
      readonly keys: readonly SuggestedKey[];
      readonly leftOut: readonly LeftOutPart[];
      /** Only when the query brings its own: otherwise an index gets that of the collection. */
      readonly collationEjson?: string;
      /** Only when the usual name is taken. */
      readonly name?: string;
    }
  | { readonly kind: 'none'; readonly reason: string };

export interface IndexSuggestionInput {
  readonly query: MongoExplainedQuery;
  readonly plan: ExplainPlan;
  readonly indexes: readonly MongoIndex[];
  readonly collection: Pick<MongoCollectionInfo, 'kind' | 'optionsEjson'>;
}

/** Thrown inside this module only: why nothing is suggested. */
class NoSuggestion extends Error {}

export function suggestIndex(input: IndexSuggestionInput): IndexSuggestion {
  try {
    return suggestion(input);
  } catch (err) {
    if (err instanceof NoSuggestion) return { kind: 'none', reason: err.message };
    throw err;
  }
}

function suggestion({ query, plan, indexes, collection }: IndexSuggestionInput): IndexSuggestion {
  const command = explainedCommand(query);
  assertCanHaveIndex(command, collection.kind);
  const own = collationOf(command.options);
  const wanted = effectiveCollation(
    own ?? collationOf(readEjsonObject(collection.optionsEjson)) ?? mongoObject()
  );
  const shape = readShape(command, wanted !== undefined);
  assertNeedsIndex(plan, shape);
  const parts = indexParts(shape);
  const keys = [...parts.pinned, ...parts.sorted, ...parts.last];
  if (keys.length === 0) throw new NoSuggestion(nothingToNarrow(shape.leftOut));

  const existing = indexes.find(
    index => sameCollation(collationOfIndex(index), wanted) && hasKeys(index, parts)
  );
  if (existing) throw new NoSuggestion(existingReason(existing));
  const usualName = defaultIndexName(keys);
  return {
    kind: 'index',
    keys,
    leftOut: shape.leftOut,
    ...(own && { collationEjson: writeEjson(own) }),
    ...(indexes.some(({ name }) => name === usualName) && {
      name: `${usualName}_${localeOf(own) ?? 'new'}`
    })
  };
}

// ── What stands in the way of any index ──

function assertCanHaveIndex(
  command: MongoExplainableCommand,
  kind: MongoCollectionInfo['kind']
): void {
  if (command.collection === undefined) {
    throw new NoSuggestion('This pipeline reads no collection, so there is nothing to index.');
  }
  if (kind === 'view') {
    throw new NoSuggestion(
      'A view has no indexes of its own. An index belongs on the collection it reads from: explain the query there.'
    );
  }
  if (kind === 'timeseries') {
    throw new NoSuggestion(
      'A time series collection only takes indexes on its time and its metadata, so none is suggested.'
    );
  }
  const forced = ['hint', 'min', 'max'].find(name => objectEntry(command.options, name));
  if (forced) {
    throw new NoSuggestion(
      `The query names its index itself (${forced}), so another one would not be used.`
    );
  }
}

/** The stages that read the queried collection, without those a `$unionWith` adds from another. */
function ownNodes(node: ExplainNode): ExplainNode[] {
  return node.stage === 'UNION' ? [] : [node, ...node.children.flatMap(ownNodes)];
}

function assertNeedsIndex(plan: ExplainPlan, { sort }: QueryShape): void {
  const nodes = ownNodes(plan.root);
  const has = (flag: ExplainNode['flags'][number]) => nodes.some(node => node.flags.includes(flag));
  const sortsInMemory = has('inMemorySort') || has('sortSpilledToDisk');
  const isServed =
    !nodes.some(({ stage }) => stage === 'COLLSCAN') &&
    !has('examinesManyDocuments') &&
    !(sortsInMemory && sort.length > 0);
  if (!isServed) return;
  if (plan.flags.includes('collectionScan')) {
    throw new NoSuggestion(
      'The scan is in another collection that the pipeline joins, so an index here would not help.'
    );
  }
  throw new NoSuggestion(
    sortsInMemory
      ? 'The pipeline sorts what it computed, and no index has that order.'
      : 'This plan needs no other index: it neither scans the collection nor sorts in memory.'
  );
}

function nothingToNarrow(leftOut: readonly LeftOutPart[]): string {
  if (leftOut.length === 0) {
    return 'The query reads every document, so no index would make it faster.';
  }
  const parts = leftOut.map(({ part, reason }) => `${part} ${reason}`);
  return `No index would narrow this query: ${parts.join('; ')}.`;
}

// ── The shape of a query ──

interface QueryShape {
  /** Fields compared with one value. */
  readonly equalities: ReadonlySet<string>;
  /** Fields compared with a list, and how long it is. */
  readonly lists: ReadonlyMap<string, number>;
  readonly ranges: ReadonlySet<string>;
  readonly sort: readonly MongoNewIndexKey[];
  readonly distinct?: string;
  readonly leftOut: readonly LeftOutPart[];
}

function readShape(command: MongoExplainableCommand, hasCollation: boolean): QueryShape {
  const reader = new FilterReader(hasCollation);
  if (command.kind === 'aggregate') {
    const sort = readPipeline(command.pipeline.items, reader);
    return { ...reader.found(), sort };
  }
  reader.read(command.filter);
  const sort = objectEntry(command.options, 'sort');
  return {
    ...reader.found(),
    sort: sort?.kind === 'object' ? readSort(sort) : [],
    ...(command.kind === 'distinct' && { distinct: command.field })
  };
}

/** The `$match` and `$sort` stages at the start: only they can read from an index. */
function readPipeline(stages: readonly MongoValue[], reader: FilterReader): MongoNewIndexKey[] {
  let sort: MongoNewIndexKey[] | undefined;
  for (const [at, stage] of stages.entries()) {
    const [name, body] = (stage.kind === 'object' && stage.entries[0]) || [];
    if (name === '$match' && body?.kind === 'object') reader.read(body);
    else if (name === '$sort' && body?.kind === 'object' && !sort) sort = readSort(body);
    else if (at === 0) {
      throw new NoSuggestion(
        `The pipeline starts with ${name ?? 'an unknown stage'}. Only $match and $sort at its start can use an index.`
      );
    } else break;
  }
  return sort ?? [];
}

function readSort(sort: MongoObject): MongoNewIndexKey[] {
  return sort.entries.map(([field, value]) => {
    const direction = 'text' in value ? Number(value.text) : NaN;
    if (!isIndexableField(field) || Math.abs(direction) !== 1) {
      throw new NoSuggestion(`No index gives the order of the sort on ${field}.`);
    }
    return { field, kind: direction === 1 ? 'asc' : 'desc' };
  });
}

/** `items.0.sku` may mean a place in a list or a field called `0`. */
function isIndexableField(field: string): boolean {
  return field
    .split('.')
    .every(part => part !== '' && !part.startsWith('$') && !/^\d+$/.test(part));
}

const NARROWS_LITTLE = 'excludes values, which narrows little';
const NOT_IN_INDEX = 'asks something an index does not answer';
const LOOKS_INTO_LISTS = 'looks into lists, for which the right index depends on the documents';

/** Operators on a field that no key is suggested for, while other fields still get theirs. */
const LEFT_OUT_OPERATORS: ReadonlyMap<string, string> = new Map([
  ['$ne', NARROWS_LITTLE],
  ['$nin', NARROWS_LITTLE],
  ['$not', NARROWS_LITTLE],
  ['$exists', 'only asks whether the field is there, which narrows little'],
  ['$type', NOT_IN_INDEX],
  ['$size', NOT_IN_INDEX],
  ['$mod', NOT_IN_INDEX],
  ['$bitsAllSet', NOT_IN_INDEX],
  ['$bitsAnySet', NOT_IN_INDEX],
  ['$bitsAllClear', NOT_IN_INDEX],
  ['$bitsAnyClear', NOT_IN_INDEX],
  ['$all', LOOKS_INTO_LISTS],
  ['$elemMatch', LOOKS_INTO_LISTS]
]);

const LEFT_OUT_CONDITIONS: ReadonlyMap<string, string> = new Map([
  ['$where', 'is JavaScript, which no index serves'],
  ['$expr', 'is an expression, for which no key is worked out here'],
  ['$nor', NARROWS_LITTLE],
  ['$jsonSchema', NOT_IN_INDEX]
]);

const REFUSED: ReadonlyMap<string, string> = new Map([
  [
    '$or',
    'Each side of an $or needs an index of its own, so no single index is suggested. Explain each side by itself.'
  ],
  ['$text', 'A text search needs a text index on the fields it searches. Create it by hand.'],
  ...['$near', '$nearSphere', '$geoWithin', '$geoIntersects'].map((name): [string, string] => [
    name,
    'A search by place needs a 2dsphere or 2d index on the field. Create it by hand.'
  ])
]);

const RANGES: ReadonlySet<string> = new Set(['$gt', '$gte', '$lt', '$lte']);

function refuse(operator: string): never {
  throw new NoSuggestion(
    REFUSED.get(operator) ??
      `The filter uses ${operator}, for which it is not known here which index serves it.`
  );
}

class FilterReader {
  private readonly equalities = new Set<string>();
  private readonly lists = new Map<string, number>();
  private readonly ranges = new Set<string>();
  private readonly leftOut: LeftOutPart[] = [];

  /** With a collation, an index holds texts in a form that regular expressions cannot be matched with. */
  constructor(private readonly hasCollation: boolean) {}

  read(filter: MongoObject): void {
    for (const [name, value] of filter.entries) {
      if (name.startsWith('$')) this.condition(name, value);
      else if (isIndexableField(name)) this.field(name, value);
      else this.leave(name, 'names a place in a list');
    }
  }

  found(): Omit<QueryShape, 'sort' | 'distinct'> {
    const { equalities, lists, ranges, leftOut } = this;
    if (equalities.has('_id') || lists.has('_id')) {
      throw new NoSuggestion('The query finds its documents by _id, which has an index already.');
    }
    return {
      equalities,
      lists: new Map([...lists].filter(([field]) => !equalities.has(field))),
      ranges: new Set([...ranges].filter(field => !equalities.has(field) && !lists.has(field))),
      leftOut
    };
  }

  private leave(part: string, reason: string): void {
    this.leftOut.push({ part, reason });
  }

  private condition(name: string, value: MongoValue): void {
    if (name === '$comment') return;
    const reason = LEFT_OUT_CONDITIONS.get(name);
    if (reason) return this.leave(name, reason);
    const sides = value.kind === 'array' ? value.items : [];
    // An `$or` with one side is that side.
    if (name !== '$and' && !(name === '$or' && sides.length === 1)) refuse(name);
    for (const side of sides) if (side.kind === 'object') this.read(side);
  }

  private field(field: string, value: MongoValue): void {
    if (value.kind === 'regex') return this.regex(field, value.pattern, value.options);
    const isOperators = value.kind === 'object' && value.entries[0]?.[0].startsWith('$');
    if (!isOperators) return this.equal(field, value);
    for (const [operator, operand] of value.entries) {
      this.operator(field, operator, operand, value);
    }
  }

  private operator(field: string, operator: string, operand: MongoValue, all: MongoObject): void {
    if (operator === '$eq') return this.equal(field, operand);
    if (operator === '$in') return this.oneOf(field, operand);
    if (RANGES.has(operator)) return void this.ranges.add(field);
    if (operator === '$options') return;
    if (operator === '$regex') {
      const options = objectEntry(all, '$options');
      const given = options?.kind === 'string' ? options.value : '';
      if (operand.kind === 'string') return this.regex(field, operand.value, given);
      if (operand.kind === 'regex') {
        return this.regex(field, operand.pattern, given || operand.options);
      }
    }
    const reason = LEFT_OUT_OPERATORS.get(operator);
    if (!reason) refuse(operator);
    this.leave(`${field}: ${operator}`, reason);
  }

  private equal(field: string, value: MongoValue): void {
    if (value.kind === 'array') return this.leave(field, 'is compared with a whole list');
    this.equalities.add(field);
  }

  private oneOf(field: string, list: MongoValue): void {
    const items = list.kind === 'array' ? list.items : [];
    if (items.some(({ kind }) => kind === 'regex' || kind === 'array')) {
      return this.leave(`${field}: $in`, 'lists more than single values');
    }
    if (items.length === 1) this.equalities.add(field);
    else this.lists.set(field, Math.min(items.length, this.lists.get(field) ?? Infinity));
  }

  private regex(field: string, pattern: string, options: string): void {
    const part = `${field}: regular expression`;
    if (this.hasCollation) return this.leave(part, 'cannot use an index that has a collation');
    if (hasFixedStart(pattern, options)) this.ranges.add(field);
    else this.leave(part, 'has no fixed start, so every value would be tried');
  }
}

/** Whether every match starts with the same text, which is what an index can look up: `^abc`, not `abc` or `^a|b`. */
export function hasFixedStart(pattern: string, options: string): boolean {
  if (/[^su]/.test(options) || pattern.includes('|')) return false;
  const [, start = '', next = ''] = /^\^([\w\s@%&,:;=<>#~'"/-]*)(.?)/s.exec(pattern) ?? [];
  // The last character is optional or repeated.
  return start.length > (/[*?{]/.test(next) ? 1 : 0);
}

// ── Equality, sort, range ──

interface IndexParts {
  /** In any order and direction. */
  readonly pinned: readonly SuggestedKey[];
  /** In this order, forwards or backwards. */
  readonly sorted: readonly SuggestedKey[];
  /** In any order and direction. */
  readonly last: readonly SuggestedKey[];
}

/** So many scans of one index the server merges to keep the order; with more it sorts in memory. */
const MAX_MERGED_SCANS = 200;

function indexParts(shape: QueryShape): IndexParts {
  const { equalities, lists, ranges, distinct, leftOut } = shape;
  const ascending = (role: SuggestedKeyRole) => (field: string) =>
    ({ field, kind: 'asc', role }) as const;
  const sort = shape.sort.filter(({ field }) => !equalities.has(field));
  const isSorted = (field: string) => sort.some(key => key.field === field);

  const merged: string[] = [];
  const longLists: string[] = [];
  let scans = 1;
  for (const [field, length] of lists) {
    if (isSorted(field)) continue;
    if (sort.length > 0 && scans * length > MAX_MERGED_SCANS) longLists.push(field);
    else {
      merged.push(field);
      scans *= length;
    }
  }
  const last = [...longLists, ...ranges].filter(field => !isSorted(field)).map(ascending('range'));
  const pinned = [...[...equalities].map(ascending('equality')), ...merged.map(ascending('list'))];
  const readsValues =
    distinct !== undefined &&
    isIndexableField(distinct) &&
    leftOut.length + last.length + sort.length === 0 &&
    !pinned.some(({ field }) => field === distinct);
  return {
    pinned,
    sorted: sort.map(key => ({ ...key, role: 'sort' })),
    last: readsValues ? [ascending('distinct')(distinct)] : last
  };
}

// ── Indexes that are there ──

function hasKeys({ keys }: MongoIndex, { pinned, sorted, last }: IndexParts): boolean {
  const areFields = (from: number, wanted: readonly SuggestedKey[]) => {
    const found = keys.slice(from, from + wanted.length);
    return wanted.every(key =>
      found.some(({ field, direction }) => field === key.field && /^-?1$/.test(direction))
    );
  };
  const given = keys.slice(pinned.length, pinned.length + sorted.length);
  const isInOrder = (forwards: '1' | '-1', backwards: '1' | '-1') =>
    sorted.every(
      ({ field, kind }, at) =>
        given[at]?.field === field &&
        given[at].direction === (kind === 'asc' ? forwards : backwards)
    );
  return (
    areFields(0, pinned) &&
    (isInOrder('1', '-1') || isInOrder('-1', '1')) &&
    areFields(pinned.length + sorted.length, last)
  );
}

/** An index with the same keys next to one that is there helps nobody: say what is wrong with that one. */
function existingReason(index: MongoIndex): string {
  const { name, isHidden, isBuilding, isSparse, partialFilterEjson } = index;
  if (isBuilding) return `The index ${name} has these keys and is still being built.`;
  if (isHidden) return `The index ${name} has these keys but is hidden. Unhide it to use it.`;
  if (partialFilterEjson !== undefined || isSparse) {
    return `The index ${name} has these keys but leaves documents out, so this query may not be able to use it.`;
  }
  return `The index ${name} starts with the keys that this query needs, so another one would not help.`;
}

// ── Collation ──

function collationOf(options: MongoObject): MongoObject | undefined {
  const collation = objectEntry(options, 'collation');
  return collation?.kind === 'object' ? collation : undefined;
}

function collationOfIndex({ collationEjson }: MongoIndex): MongoObject | undefined {
  return collationEjson === undefined ? undefined : readEjsonObject(collationEjson);
}

function localeOf(collation: MongoObject | undefined): string | undefined {
  const locale = collation && objectEntry(collation, 'locale');
  return locale?.kind === 'string' ? locale.value : undefined;
}

/** `simple` is how a query asks for no collation at all. */
function effectiveCollation(collation: MongoObject): MongoObject | undefined {
  const locale = localeOf(collation);
  return locale === undefined || locale === 'simple' ? undefined : collation;
}
