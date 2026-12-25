// ──────────────────────────────────────────────
// explainPlan.ts: the server's reply to `explain` as one tree, whatever its shape: find or aggregate, one server or
// shards, the classic engine or the slot-based one (SBE). The root gives the result; children feed their parent.
//
// The reply is not a stable format, so nothing here expects a field to be there. A stage it does not know is a node with
// its name and fields.
// ──────────────────────────────────────────────

import { shellText } from './mongoShellText';
import { objectEntry, type MongoEntry, type MongoObject, type MongoValue } from './mongoValue';

export type ExplainFlag =
  'collectionScan' | 'inMemorySort' | 'sortSpilledToDisk' | 'examinesManyDocuments';

export interface ExplainFact {
  readonly name: string;
  readonly text: string;
}

export interface ExplainIndexBounds {
  readonly field: string;
  readonly ranges: readonly string[];
}

/** Numbers are absent when the query did not run (`queryPlanner`) or the server gives none for the stage. */
export interface ExplainNode {
  /** The server's name, such as `IXSCAN` or `$group`. */
  readonly stage: string;
  /** The shard, `$facet` output or collection this branch is for. */
  readonly label?: string;
  readonly facts: readonly ExplainFact[];
  readonly indexName?: string;
  readonly indexBounds: readonly ExplainIndexBounds[];
  /** What this stage examined itself, without its children. */
  readonly docsExamined?: number;
  readonly keysExamined?: number;
  readonly returned?: number;
  /** Children included, as the server counts it. */
  readonly timeMs?: number;
  readonly flags: readonly ExplainFlag[];
  readonly children: readonly ExplainNode[];
}

export interface ExplainRejectedPlan {
  readonly shard?: string;
  readonly plan: ExplainNode;
}

export interface ExplainPlan {
  readonly root: ExplainNode;
  /** False for `queryPlanner`, which has no numbers. */
  readonly executed: boolean;
  readonly returned?: number;
  readonly docsExamined?: number;
  readonly keysExamined?: number;
  readonly timeMs?: number;
  /** Why the explained query failed on the server, if it did. */
  readonly error?: string;
  /** Every flag in the tree, once. */
  readonly flags: readonly ExplainFlag[];
  readonly rejectedPlans: readonly ExplainRejectedPlan[];
}

/** Examining fewer documents than this is cheap, whatever comes back. */
const MANY_EXAMINED = 100;
const EXAMINED_PER_RETURNED = 10;

const MAX_FACT_LENGTH = 500;

/** Not facts: shown in fields of their own, or counters and ids of the engine that help nobody read a plan. */
const HIDDEN_FIELDS: ReadonlySet<string> = new Set([
  'stage',
  'planNodeId',
  'indexName',
  'indexBounds',
  'nReturned',
  'docsExamined',
  'keysExamined',
  'totalDocsExamined',
  'totalKeysExamined',
  'executionTimeMillis',
  'executionTimeMillisEstimate',
  'executionTimeMicros',
  'executionTimeNanos',
  'works',
  'advanced',
  'needTime',
  'needYield',
  'saveState',
  'restoreState',
  'isEOF',
  'isCached',
  'indexVersion',
  'multiKeyPaths'
]);

/** About the server and the request, not the plan. */
const REPLY_FIELDS: ReadonlySet<string> = new Set([
  'ok',
  'command',
  'explainVersion',
  'serverInfo',
  'serverParameters',
  'queryShapeHash',
  '$clusterTime',
  'operationTime'
]);

export function readExplainPlan(reply: MongoValue): ExplainPlan {
  const reader = new ExplainReader();
  const root = reader.reply(reply);
  const { docsExamined, keysExamined, timeMs } = reader.totals;
  return {
    root,
    executed: reader.executed,
    returned: root.returned,
    docsExamined,
    keysExamined,
    timeMs,
    error: reader.error,
    flags: [...new Set(flagsIn(root))],
    rejectedPlans: reader.rejectedPlans
  };
}

function flagsIn(node: ExplainNode): ExplainFlag[] {
  return [...node.flags, ...node.children.flatMap(flagsIn)];
}

// ── Reading fields that may not be there ──

function objectField(object: MongoObject | undefined, name: string): MongoObject | undefined {
  const value = object && objectEntry(object, name);
  return value?.kind === 'object' ? value : undefined;
}

function objectItems(value: MongoValue | undefined): MongoObject[] {
  return value?.kind === 'array' ? value.items.filter(item => item.kind === 'object') : [];
}

function numberField(object: MongoObject | undefined, name: string): number | undefined {
  const value = object && objectEntry(object, name);
  if (value?.kind !== 'int' && value?.kind !== 'long' && value?.kind !== 'double') return undefined;
  const number = Number(value.text);
  return Number.isFinite(number) ? number : undefined;
}

function stringField(object: MongoObject | undefined, name: string): string | undefined {
  const value = object && objectEntry(object, name);
  return value?.kind === 'string' ? value.value : undefined;
}

function isTrue(object: MongoObject, name: string): boolean {
  const value = objectEntry(object, name);
  return value?.kind === 'bool' && value.value;
}

function sum(...numbers: readonly (number | undefined)[]): number | undefined {
  const known = numbers.filter(number => number !== undefined);
  return known.length === 0 ? undefined : known.reduce((total, number) => total + number, 0);
}

function largest(...numbers: readonly (number | undefined)[]): number | undefined {
  const known = numbers.filter(number => number !== undefined);
  return known.length === 0 ? undefined : Math.max(...known);
}

// ── Facts and flags ──

function factText(value: MongoValue): string {
  const text = plainText(value);
  return text.length > MAX_FACT_LENGTH ? `${text.slice(0, MAX_FACT_LENGTH)}…` : text;
}

function plainText(value: MongoValue): string {
  if (value.kind === 'string') return value.value;
  if (value.kind === 'int' || value.kind === 'long' || value.kind === 'double') return value.text;
  return shellText(value);
}

/** `isSparse: false` and `spills: 0` say that nothing happened. */
function saysNothing(value: MongoValue): boolean {
  if (value.kind === 'bool') return !value.value;
  if (value.kind === 'int' || value.kind === 'long') return value.text === '0';
  return value.kind === 'null';
}

function factsOf(entries: readonly MongoEntry[]): ExplainFact[] {
  return entries
    .filter(([name, value]) => !HIDDEN_FIELDS.has(name) && !saysNothing(value))
    .map(([name, value]) => ({ name, text: factText(value) }));
}

function indexBoundsOf(stage: MongoObject): ExplainIndexBounds[] {
  const bounds = objectField(stage, 'indexBounds');
  return (bounds?.entries ?? []).map(([field, ranges]) => ({
    field,
    ranges: ranges.kind === 'array' ? ranges.items.map(factText) : [factText(ranges)]
  }));
}

interface StageNumbers {
  readonly docsExamined?: number;
  readonly keysExamined?: number;
  readonly returned?: number;
  readonly timeMs?: number;
  readonly spilled: boolean;
}

function scanFlags(stage: string, { docsExamined, returned }: StageNumbers): ExplainFlag[] {
  const flags: ExplainFlag[] = [];
  if (stage === 'COLLSCAN') flags.push('collectionScan');
  if (docsExamined !== undefined && returned !== undefined) {
    const isMany = docsExamined >= MANY_EXAMINED;
    if (isMany && docsExamined > EXAMINED_PER_RETURNED * Math.max(returned, 1)) {
      flags.push('examinesManyDocuments');
    }
  }
  return flags;
}

function sortFlags(stage: string, spilled: boolean): ExplainFlag[] {
  if (stage !== 'SORT' && stage !== '$sort') return [];
  return [spilled ? 'sortSpilledToDisk' : 'inMemorySort'];
}

/** A join that reads the other collection whole: `$lookup` counts such scans, SBE names the strategy. */
function joinFlags(stage: MongoObject): ExplainFlag[] {
  const strategy = stringField(stage, 'strategy');
  const scans = (numberField(stage, 'collectionScans') ?? 0) > 0;
  return scans || strategy === 'NestedLoopJoin' || strategy === 'HashJoin'
    ? ['collectionScan']
    : [];
}

function hasSpilled(stage: MongoObject): boolean {
  return isTrue(stage, 'usedDisk') || (numberField(stage, 'spills') ?? 0) > 0;
}

// ── Stages of a query plan ──

type NumbersOf = (stage: MongoObject) => StageNumbers;

/** The classic engine keeps the numbers on the stage itself. */
function ownNumbers(stage: MongoObject): StageNumbers {
  return {
    docsExamined: numberField(stage, 'docsExamined'),
    keysExamined: numberField(stage, 'keysExamined'),
    returned: numberField(stage, 'nReturned'),
    timeMs: numberField(stage, 'executionTimeMillisEstimate'),
    spilled: hasSpilled(stage)
  };
}

/**
 * The stages in `inputStage`, `inputStages`, `outerStage`, `thenStage` and the like. The name counts too: a projection
 * can hold a text under a field that is called `stage`.
 */
function stagesIn([name, value]: MongoEntry): MongoObject[] {
  if (!/stages?$/i.test(name)) return [];
  const candidates = value.kind === 'object' ? [value] : objectItems(value);
  return candidates.filter(candidate => stringField(candidate, 'stage') !== undefined);
}

function planNode(stage: MongoObject, numbersOf: NumbersOf): ExplainNode {
  const name = stringField(stage, 'stage') ?? 'UNKNOWN';
  const inputs: MongoObject[] = [];
  const own: MongoEntry[] = [];
  for (const entry of stage.entries) {
    const found = stagesIn(entry);
    if (found.length > 0) inputs.push(...found);
    else own.push(entry);
  }
  const { spilled, ...numbers } = numbersOf(stage);
  return {
    stage: name,
    facts: factsOf(own),
    indexName: stringField(stage, 'indexName'),
    indexBounds: indexBoundsOf(stage),
    ...numbers,
    flags: [
      ...scanFlags(name, { ...numbers, spilled }),
      ...sortFlags(name, spilled),
      ...joinFlags(stage)
    ],
    children: inputs.map(input => planNode(input, numbersOf))
  };
}

/**
 * SBE runs many small slot stages for one stage of the plan; `planNodeId` says which. The first one met from the top
 * gives what the plan's stage returned, and what they examined is added up.
 */
function slotNumbers(executionStages: MongoObject | undefined): NumbersOf {
  const byNode = new Map<number, StageNumbers>();
  const visit = (stage: MongoObject) => {
    const id = numberField(stage, 'planNodeId');
    if (id !== undefined) {
      const seen = byNode.get(id);
      const own = ownNumbers(stage);
      byNode.set(id, {
        docsExamined: sum(seen?.docsExamined, own.docsExamined ?? slotReads(stage)),
        keysExamined: sum(seen?.keysExamined, own.keysExamined),
        returned: seen ? seen.returned : own.returned,
        timeMs: seen ? seen.timeMs : own.timeMs,
        spilled: own.spilled || (seen?.spilled ?? false)
      });
    }
    stage.entries.flatMap(stagesIn).forEach(visit);
  };
  if (executionStages) visit(executionStages);
  return stage => byNode.get(numberField(stage, 'planNodeId') ?? NaN) ?? { spilled: false };
}

/** Slot stages that read documents count them as `numReads`; on an index stage that field counts keys. */
function slotReads(stage: MongoObject): number | undefined {
  const name = stringField(stage, 'stage') ?? '';
  return /^(?:p?scan|seek)/.test(name) ? numberField(stage, 'numReads') : undefined;
}

// ── The reply ──

/** A node the server's reply has no stage for, or one that only groups others. */
function groupNode(stage: string, children: readonly ExplainNode[], label?: string): ExplainNode {
  return {
    stage,
    label,
    facts: [],
    indexBounds: [],
    returned: sum(...children.map(child => child.returned)),
    timeMs: largest(...children.map(child => child.timeMs)),
    flags: [],
    children
  };
}

class ExplainReader {
  readonly rejectedPlans: ExplainRejectedPlan[] = [];
  readonly totals: { docsExamined?: number; keysExamined?: number; timeMs?: number } = {};
  executed = false;
  error: string | undefined;

  reply(reply: MongoValue): ExplainNode {
    if (reply.kind !== 'object') {
      return { ...groupNode('UNKNOWN', []), facts: [{ name: 'reply', text: factText(reply) }] };
    }
    const shards = objectField(reply, 'shards');
    if (shards && shards.entries.length > 0) return this.shardedPipeline(reply, shards);
    return this.server(reply);
  }

  /** What one server answers: a plan, or the stages of a pipeline that starts with one. */
  private server(reply: MongoObject, shard?: string): ExplainNode {
    const stages = objectItems(objectEntry(reply, 'stages'));
    if (stages.length > 0) return this.pipeline(stages, shard) ?? groupNode('UNKNOWN', []);
    if (objectField(reply, 'queryPlanner')) return this.query(reply, shard);
    const facts = factsOf(reply.entries.filter(([name]) => !REPLY_FIELDS.has(name)));
    return { ...groupNode('UNKNOWN', []), facts };
  }

  /** `queryPlanner` and `executionStats` side by side: a find, or the `$cursor` a pipeline reads from. */
  private query(section: MongoObject, shard?: string): ExplainNode {
    const planner = objectField(section, 'queryPlanner');
    const stats = objectField(section, 'executionStats');
    if (stats) this.addStats(stats);
    this.addRejected(planner, shard);
    return this.plan(objectField(planner, 'winningPlan'), objectField(stats, 'executionStages'));
  }

  private addStats(stats: MongoObject): void {
    this.executed = true;
    this.addTotals(
      numberField(stats, 'totalDocsExamined'),
      numberField(stats, 'totalKeysExamined'),
      numberField(stats, 'executionTimeMillis')
    );
    this.addFailure(stats);
  }

  private addFailure(stats: MongoObject): void {
    const success = objectEntry(stats, 'executionSuccess');
    if (success?.kind === 'bool' && !success.value) {
      this.error ??= stringField(stats, 'errorMessage') ?? 'The query failed on the server';
    }
  }

  private addTotals(docsExamined?: number, keysExamined?: number, timeMs?: number): void {
    this.totals.docsExamined = sum(this.totals.docsExamined, docsExamined);
    this.totals.keysExamined = sum(this.totals.keysExamined, keysExamined);
    this.totals.timeMs = largest(this.totals.timeMs, timeMs);
  }

  private addRejected(planner: MongoObject | undefined, shard?: string): void {
    for (const plan of objectItems(planner && objectEntry(planner, 'rejectedPlans'))) {
      this.rejectedPlans.push({
        shard,
        plan: planNode(objectField(plan, 'queryPlan') ?? plan, ownNumbers)
      });
    }
  }

  private plan(winning: MongoObject | undefined, executed: MongoObject | undefined): ExplainNode {
    const shards = objectItems(winning && objectEntry(winning, 'shards'));
    if (winning && shards.length > 0) return this.shardedPlan(winning, shards, executed);
    const slotPlan = objectField(winning, 'queryPlan');
    if (slotPlan) return planNode(slotPlan, slotNumbers(executed));
    const stage = executed ?? winning;
    return stage ? planNode(stage, ownNumbers) : groupNode('UNKNOWN', []);
  }

  // ── Shards ──

  private shardedPlan(
    winning: MongoObject,
    shards: readonly MongoObject[],
    executed: MongoObject | undefined
  ): ExplainNode {
    const ran = objectItems(executed && objectEntry(executed, 'shards'));
    // From 9.0 on a router answers with the plan, where older ones refuse.
    for (const stats of ran) this.addFailure(stats);
    const children = shards.map(planner => {
      const shard = stringField(planner, 'shardName') ?? '';
      const stats = ran.find(candidate => stringField(candidate, 'shardName') === shard);
      this.addRejected(planner, shard);
      const plan = this.plan(
        objectField(planner, 'winningPlan'),
        objectField(stats, 'executionStages')
      );
      return groupNode('SHARD', [plan], shard);
    });
    const entries = winning.entries.filter(([name]) => name !== 'shards');
    return {
      ...groupNode(stringField(winning, 'stage') ?? 'UNKNOWN', children),
      facts: factsOf(entries),
      returned: numberField(executed, 'nReturned'),
      timeMs: numberField(executed, 'executionTimeMillis')
    };
  }

  /** Each shard explains its own part; `splitPipeline` has the part that merges them, never with numbers. */
  private shardedPipeline(reply: MongoObject, shards: MongoObject): ExplainNode {
    const parts = shards.entries.map(([shard, answer]) =>
      groupNode(
        'SHARD',
        [answer.kind === 'object' ? this.server(answer, shard) : this.reply(answer)],
        shard
      )
    );
    const merging = objectItems(
      objectEntry(objectField(reply, 'splitPipeline') ?? reply, 'mergerPart')
    );
    const name = parts.length === 1 && merging.length === 0 ? 'SINGLE_SHARD' : 'SHARD_MERGE';
    const mergeType = objectEntry(reply, 'mergeType');
    const merged: ExplainNode = {
      ...groupNode(name, parts),
      facts: mergeType ? factsOf([['mergeType', mergeType]]) : []
    };
    return this.pipeline(merging, undefined, merged) ?? merged;
  }

  // ── Pipelines ──

  /** The stages as a chain with the last one on top. `input` feeds the first. */
  private pipeline(
    stages: readonly MongoObject[],
    shard?: string,
    input?: ExplainNode
  ): ExplainNode | undefined {
    let below = input;
    for (const stage of stages) below = this.pipelineStage(stage, below, shard);
    return below;
  }

  private pipelineStage(
    stage: MongoObject,
    input: ExplainNode | undefined,
    shard?: string
  ): ExplainNode {
    const [[name, body] = ['UNKNOWN', stage] as const, ...others] = stage.entries;
    // `$cursor`, and `$geoNearCursor` alike, stand for the query plan inside them.
    if (body.kind === 'object' && objectField(body, 'queryPlanner')) return this.query(body, shard);

    const numbers: StageNumbers = {
      docsExamined: numberField(stage, 'totalDocsExamined'),
      keysExamined: numberField(stage, 'totalKeysExamined'),
      returned: numberField(stage, 'nReturned'),
      timeMs: numberField(stage, 'executionTimeMillisEstimate'),
      spilled: hasSpilled(stage)
    };
    this.addTotals(numbers.docsExamined, numbers.keysExamined, numbers.timeMs);
    const branches = this.branches(name, body, shard);
    const { spilled, ...shown } = numbers;
    return {
      stage: name,
      facts: [
        ...(branches.length > 0 ? [] : [{ name: 'definition', text: factText(body) }]),
        ...factsOf(others)
      ],
      indexBounds: [],
      ...shown,
      flags: [...sortFlags(name, spilled), ...joinFlags(stage)],
      children: [...(input ? [input] : []), ...branches]
    };
  }

  /** The pipelines inside a stage that the server explains too. */
  private branches(name: string, body: MongoValue, shard?: string): ExplainNode[] {
    if (body.kind !== 'object') return [];
    if (name === '$facet') {
      return body.entries.flatMap(([output, value]) => {
        // Every output starts with a stage that only hands the input over.
        const stages = objectItems(value).filter(
          stage => stage.entries[0]?.[0] !== '$internalFacetTeeConsumer'
        );
        const top = this.pipeline(stages, shard);
        return top ? [groupNode('FACET', [top], output)] : [];
      });
    }
    if (name === '$unionWith') {
      const stages = objectItems(objectEntry(body, 'pipeline'));
      const isExplained = stages.some(stage => objectField(stage, '$cursor') !== undefined);
      const top = isExplained ? this.pipeline(stages, shard) : undefined;
      return top ? [groupNode('UNION', [top], stringField(body, 'coll'))] : [];
    }
    return [];
  }
}
