// ──────────────────────────────────────────────
// planText.ts: what the Explain tab says about a plan, in words.
// ──────────────────────────────────────────────

import { explainedCommand, type MongoExplainedQuery } from '@ext/dialect-mongodb/shared/explainOps';
import type {
  ExplainFlag,
  ExplainNode,
  ExplainPlan
} from '@ext/dialect-mongodb/shared/explainPlan';
import type { SuggestedKeyRole } from '@ext/dialect-mongodb/shared/indexSuggestion';
import { formatMongoCommand } from '@ext/dialect-mongodb/shared/mongoScript/formatMongoCommand';

export const FLAG_TEXTS: Readonly<Record<ExplainFlag, { name: string; meaning: string }>> = {
  collectionScan: {
    name: 'Collection scan',
    meaning: 'Reads every document of a collection, because it uses no index.'
  },
  inMemorySort: {
    name: 'Sort in memory',
    meaning: 'No index gives the order, so the server collects the documents and sorts them.'
  },
  sortSpilledToDisk: {
    name: 'Sort on disk',
    meaning: 'There was too much to sort in memory, so the server wrote it to disk.'
  },
  examinesManyDocuments: {
    name: 'Examines many documents',
    meaning: 'Reads more than ten documents for each one it returns.'
  }
};

/** Names a reader may not know. A stage that is not here is shown by its name alone. */
const STAGE_MEANINGS: ReadonlyMap<string, string> = new Map([
  ['COLLSCAN', 'reads the whole collection'],
  ['IXSCAN', 'reads an index'],
  ['EXPRESS_IXSCAN', 'reads one entry of an index'],
  ['EXPRESS_CLUSTERED_IXSCAN', 'reads one document by its key'],
  ['CLUSTERED_IXSCAN', 'reads documents in the order of their key'],
  ['IDHACK', 'finds one document by _id'],
  ['COUNT_SCAN', 'counts entries of an index'],
  ['DISTINCT_SCAN', 'jumps from value to value in an index'],
  ['FETCH', 'reads the documents'],
  ['SORT', 'sorts'],
  ['SORT_MERGE', 'merges parts that are in order'],
  ['LIMIT', 'stops after enough documents'],
  ['SKIP', 'skips documents'],
  ['PROJECTION_COVERED', 'answers from the index alone'],
  ['PROJECTION_SIMPLE', 'picks fields'],
  ['PROJECTION_DEFAULT', 'computes fields'],
  ['SHARDING_FILTER', 'leaves out documents that belong to another shard'],
  ['SHARD_MERGE', 'joins what the shards return'],
  ['SHARD_MERGE_SORT', 'joins what the shards return, in order'],
  ['SINGLE_SHARD', 'asks one shard'],
  ['EOF', 'returns nothing'],
  ['OR', 'joins the sides of an $or'],
  ['UNKNOWN', 'an answer in a form this view does not know']
]);

/** Stages this pack makes up to group others: their label says it all. */
const GROUP_NAMES: ReadonlyMap<string, string> = new Map([
  ['SHARD', 'Shard'],
  ['FACET', 'Output'],
  ['UNION', 'Union with']
]);

export function stageHeading({ stage, label }: ExplainNode): { name: string; meaning?: string } {
  const group = GROUP_NAMES.get(stage);
  if (group) return { name: label ? `${group} ${label}` : group };
  return { name: stage, meaning: STAGE_MEANINGS.get(stage) };
}

export const KEY_REASONS: Readonly<Record<SuggestedKeyRole, string>> = {
  equality: 'is compared with one value, so it comes first',
  list: 'is compared with a short list of values, each of which the index finds directly',
  sort: 'gives the order, so nothing has to be sorted in memory',
  range: 'is narrowed by a range, which comes after the order',
  distinct: 'holds the values that are asked for'
};

export const numberText = (value: number) => value.toLocaleString('en-US');

export const amountText = (value: number, one: string, many = `${one}s`) =>
  `${numberText(value)} ${value === 1 ? one : many}`;

/** "examined 10,000 documents and 0 keys, returned 12"; nothing for a stage without numbers. */
export function stageNumbers({ docsExamined, keysExamined, returned }: ExplainNode): string {
  const examined = [
    docsExamined !== undefined && amountText(docsExamined, 'document'),
    keysExamined !== undefined && amountText(keysExamined, 'key')
  ].filter(part => part !== false);
  return [
    examined.length > 0 && `examined ${examined.join(' and ')}`,
    returned !== undefined && `returned ${numberText(returned)}`
  ]
    .filter(part => part !== false)
    .join(', ');
}

export function queryText(query: MongoExplainedQuery): string {
  return formatMongoCommand(explainedCommand(query));
}

/** Whether the plan was understood, so that the absence of a flag means something. */
export function isReadable({ root }: ExplainPlan): boolean {
  const areKnown = (node: ExplainNode): boolean =>
    node.stage !== 'UNKNOWN' && node.children.every(areKnown);
  return areKnown(root);
}
