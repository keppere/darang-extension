// ──────────────────────────────────────────────
// pipelineOps.ts: what the ops of the pipeline builder take and give, and how a preview is kept small.
// ──────────────────────────────────────────────

import { shellText } from './mongoShellText';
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
}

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
}

/** The pipeline with a limit at its end, for one document more than is shown, and one before the first stage that needs it. */
export function planPreview({ items }: MongoArray): PreviewPlan {
  const end = limitStage(PREVIEW_DOCUMENTS + 1);
  const at = firstUnlimited(items);
  if (at === -1) return { pipeline: mongoArray([...items, end]) };
  const input = limitStage(PREVIEW_INPUT_DOCUMENTS);
  return {
    pipeline: mongoArray([...items.slice(0, at), input, ...items.slice(at), end]),
    limitedAt: stageOperator(items[at])
  };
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
  if (limit?.[0] !== '$limit' && limit?.[0] !== '$sample') return false;
  const size = limit[0] === '$sample' ? sampleSize(limit[1]) : limit[1];
  return size !== undefined && 'text' in size && Number(size.text) <= PREVIEW_INPUT_DOCUMENTS;
}

function sampleSize(sample: MongoValue): MongoValue | undefined {
  return sample.kind === 'object' ? sample.entries.find(([key]) => key === 'size')?.[1] : undefined;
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

function targetName(target: MongoValue, database: string): string {
  if (target.kind === 'string') return `"${database}.${target.value}"`;
  const db = target.kind === 'object' ? objectEntry(target, 'db') : undefined;
  const coll = target.kind === 'object' ? objectEntry(target, 'coll') : undefined;
  if (coll?.kind !== 'string') return shellText(target);
  return `"${db?.kind === 'string' ? db.value : database}.${coll.value}"`;
}
