// ──────────────────────────────────────────────
// pipelineOps.ts: what the ops of the pipeline builder take and give, and how a preview is kept small.
// ──────────────────────────────────────────────

import { shellText } from './mongoShellText';
import { isFirstOnly } from './pipelineStages';
import {
  mongoArray,
  mongoObject,
  objectEntry,
  type MongoArray,
  type MongoValue
} from './mongoValue';
import type { MongoCollectionTarget } from './ops';

export interface MongoPreviewPipelineRequest extends MongoCollectionTarget {
  readonly pipelineEjson: string;
}

export interface MongoPipelinePreview {
  readonly documentEjsons: readonly string[];
  readonly hasMore: boolean;
  /** The stage that got only the first `PREVIEW_INPUT_DOCUMENTS`, because it reads all of them before it answers. */
  readonly limitedAt?: string;
  /** The documents are so large that fewer are shown. */
  readonly isCutBySize: boolean;
  /** Why a search may have found nothing. */
  readonly note?: string;
}

/** An error of the server is an answer and not a throw: while someone types, many a preview ends in one. */
export type MongoPreviewOutcome =
  | { readonly kind: 'done'; readonly preview: MongoPipelinePreview }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * `unknown`: the answer never came, or it leaves open whether the pipeline was carried out. `done` also after a Stop that
 * came too late.
 */
export type MongoRunPipelineOutcome =
  | { readonly kind: 'done' }
  | { readonly kind: 'failed' | 'stopped' | 'unknown'; readonly message: string };

/** A pipeline that ends in `$out` or `$merge`. */
export interface MongoRunPipelineRequest extends MongoCollectionTarget {
  readonly pipelineEjson: string;
  readonly isConfirmed: boolean;
}

export const PREVIEW_DOCUMENTS = 20;
export const PREVIEW_BYTES = 2 * 1024 * 1024;
export const PREVIEW_MAX_TIME_MS = 10_000;
export const PREVIEW_INPUT_DOCUMENTS = 10_000;

/** These read their whole input before they give the first document. The others stop once enough came out. */
const BLOCKING_STAGES: ReadonlySet<string> = new Set([
  '$bucket',
  '$bucketAuto',
  '$count',
  '$densify',
  '$facet',
  '$fill',
  '$group',
  '$sample',
  '$setWindowFields',
  '$sort',
  '$sortByCount'
]);

/** One document going in can give many. */
const GROWING_STAGES: ReadonlySet<string> = new Set(['$densify', '$unwind', '$unionWith']);

export interface PreviewPlan {
  readonly pipeline: MongoArray;
  readonly limitedAt?: string;
  /** What reaches that stage is at most what the collection has. */
  readonly isInputWithinCollection: boolean;
}

/** The pipeline with a limit at its end, for one document more than is shown, and one before the first stage that needs it. */
export function planPreview({ items: asked }: MongoArray): PreviewPlan {
  const items = withStableSorts(asked);
  const end = limitStage(PREVIEW_DOCUMENTS + 1);
  const at = firstUnlimited(items);
  if (at === -1) {
    return { pipeline: mongoArray([...items, end]), isInputWithinCollection: true };
  }
  const input = limitStage(PREVIEW_INPUT_DOCUMENTS);
  return {
    pipeline: mongoArray([...items.slice(0, at), input, ...items.slice(at), end]),
    limitedAt: stageOperator(items[at]),
    isInputWithinCollection: !items
      .slice(0, at)
      .some(stage => GROWING_STAGES.has(stageOperator(stage)))
  };
}

/** After these, `_id` is still the one of the collection: unique, and never a list. */
const KEEPS_ID: ReadonlySet<string> = new Set([
  '$limit',
  '$lookup',
  '$match',
  '$search',
  '$skip',
  '$sort',
  '$vectorSearch'
]);
const MAX_SORT_KEYS = 32;

/**
 * Each stage has a preview of its own, so a sort that leaves ties open could give every one of them other documents.
 * With `_id` as its last key it gives the same ones each time.
 */
function withStableSorts(stages: readonly MongoValue[]): readonly MongoValue[] {
  const changesId = stages.findIndex(stage => !KEEPS_ID.has(stageOperator(stage)));
  const end = changesId === -1 ? stages.length : changesId;
  return stages.map((stage, at) => (at < end ? withStableSort(stage) : stage));
}

function withStableSort(stage: MongoValue): MongoValue {
  const [operator, keys] = (stage.kind === 'object' && stage.entries[0]) || [];
  if (operator !== '$sort' || keys?.kind !== 'object') return stage;
  const isComplete = keys.entries.some(([key]) => key === '_id' || key.startsWith('_id.'));
  if (isComplete || keys.entries.length === 0 || keys.entries.length >= MAX_SORT_KEYS) return stage;
  return mongoObject([
    ['$sort', mongoObject([...keys.entries, ['_id', { kind: 'int', text: '1' }]])]
  ]);
}

function limitStage(count: number): MongoValue {
  return mongoObject([['$limit', { kind: 'int', text: String(count) }]]);
}

export function stageOperator(stage: MongoValue): string {
  return stage.kind === 'object' ? (stage.entries[0]?.[0] ?? '') : '';
}

function firstUnlimited(stages: readonly MongoValue[]): number {
  let isLimited = false;
  for (const [at, stage] of stages.entries()) {
    const operator = stageOperator(stage);
    // At the start, `$sample` picks at random without reading the collection.
    const isBlocking = BLOCKING_STAGES.has(operator) && !(at === 0 && operator === '$sample');
    if (isBlocking && !isLimited) return at;
    if (GROWING_STAGES.has(operator)) isLimited = false;
    else if (isLowLimit(stage)) isLimited = true;
  }
  return -1;
}

function isLowLimit(stage: MongoValue): boolean {
  const limit = stage.kind === 'object' ? stage.entries[0] : undefined;
  if (!limit) return false;
  const [operator, body] = limit;
  const size = operator === '$limit' ? body : sizeIn(body, LIMITING_FIELDS.get(operator));
  return size !== undefined && 'text' in size && Number(size.text) <= PREVIEW_INPUT_DOCUMENTS;
}

/** The field that says how many documents such a stage gives at most. */
const LIMITING_FIELDS: ReadonlyMap<string, string> = new Map([
  ['$sample', 'size'],
  ['$vectorSearch', 'limit']
]);

function sizeIn(body: MongoValue, field: string | undefined): MongoValue | undefined {
  return body.kind === 'object' && field !== undefined ? objectEntry(body, field) : undefined;
}

/** The search a pipeline starts with. */
export function firstSearch({
  items: [first]
}: MongoArray): { readonly operator: string; readonly body: MongoValue } | undefined {
  const [operator, body] = (first?.kind === 'object' && first.entries[0]) || [];
  return operator !== undefined && body && isFirstOnly(operator) ? { operator, body } : undefined;
}

/** What the last stage does to which collection, in words. Undefined when it writes nothing. */
export function writtenBy({ items }: MongoArray, database: string): string | undefined {
  const last = items.at(-1);
  if (last?.kind !== 'object') return undefined;
  const [operator, value] = last.entries[0] ?? [];
  if (value === undefined) return undefined;
  if (operator === '$out') {
    return `$out replaces everything in ${targetName(value, database)}.`;
  }
  if (operator !== '$merge') return undefined;
  const into = value.kind === 'object' ? (objectEntry(value, 'into') ?? value) : value;
  return `$merge changes documents in ${targetName(into, database)}.`;
}

/**
 * What a run that failed or was stopped may have left behind. `$out` swaps the collection once its result is complete;
 * `$merge` changes one document after the other.
 */
export function leftBehind({ items }: MongoArray, isOpen: boolean): string {
  if (stageOperator(items.at(-1) ?? mongoArray([])) === '$merge') {
    const finished = isOpen ? ' It may also have finished.' : '';
    return `Documents that $merge had already changed stay changed.${finished}`;
  }
  return isOpen
    ? '$out replaces the collection in one step at its end, and that may have happened.'
    : '';
}

function targetName(target: MongoValue, database: string): string {
  if (target.kind === 'string') return `"${database}.${target.value}"`;
  const db = target.kind === 'object' ? objectEntry(target, 'db') : undefined;
  const coll = target.kind === 'object' ? objectEntry(target, 'coll') : undefined;
  if (coll?.kind !== 'string') return shellText(target);
  return `"${db?.kind === 'string' ? db.value : database}.${coll.value}"`;
}
