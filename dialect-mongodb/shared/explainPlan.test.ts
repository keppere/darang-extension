import { describe, expect, it } from 'vitest';
import { readExplainPlan, type ExplainNode, type ExplainPlan } from './explainPlan';
import { readEjson } from './mongoEjson';
import { parseMongoScript } from './mongoScript';
import type { MongoValue } from './mongoValue';
import fixture from './explainPlan.fixture.json';

/** Replies of MongoDB 8.0 as canonical EJSON, keyed `<topology>.<case>.<verbosity>`, without what names the server. */
const REPLIES: Record<string, string> = fixture;

function real(name: string): ExplainPlan {
  return readExplainPlan(readEjson(REPLIES[name]));
}

/** A reply written in shell syntax, for the shapes the lab did not give. */
function reply(text: string): MongoValue {
  const result = parseMongoScript(`db.runCommand(${text})`);
  if (!result.ok) throw new Error(result.error.message);
  const { command } = result.statements[0];
  if (command.kind !== 'runCommand') throw new Error('Expected a document');
  return command.command;
}

function planOf(text: string): ExplainPlan {
  return readExplainPlan(reply(text));
}

/** `SORT(COLLSCAN)`, with labels as `SHARD:s1`. */
function shape(node: ExplainNode): string {
  const name = node.label === undefined ? node.stage : `${node.stage}:${node.label}`;
  return node.children.length === 0 ? name : `${name}(${node.children.map(shape).join(', ')})`;
}

function nodesOf(node: ExplainNode): ExplainNode[] {
  return [node, ...node.children.flatMap(nodesOf)];
}

function stage(plan: ExplainPlan, name: string): ExplainNode {
  const found = nodesOf(plan.root).find(node => node.stage === name);
  if (!found) throw new Error(`No ${name} in ${shape(plan.root)}`);
  return found;
}

const SINGLE_SERVER_SHAPES = {
  collscan: 'COLLSCAN',
  ixscan: 'FETCH(IXSCAN)',
  covered: 'PROJECTION_COVERED(IXSCAN)',
  sort: 'SORT(COLLSCAN)',
  idlookup: 'EXPRESS_IXSCAN',
  empty: 'EOF',
  or: 'SUBPLAN(COLLSCAN)',
  group: '$sort(GROUP(PROJECTION_COVERED(IXSCAN)))',
  lookup: '$limit($lookup(FETCH(IXSCAN)))',
  facet: '$facet(COLLSCAN, FACET:a($project($group)), FACET:b($limit))'
};

describe('real replies', () => {
  it.each(Object.entries(SINGLE_SERVER_SHAPES))('%s becomes one tree', (name, expected) => {
    expect(shape(real(`standalone.${name}.executionStats`).root)).toBe(expected);
    expect(shape(real(`sharded.${name}.executionStats`).root)).toBe(
      `SINGLE_SHARD(SHARD:s1(${expected}))`
    );
  });

  it.each(['ixscan', 'group', 'facet'] as const)('%s without numbers has the same tree', name => {
    for (const topology of ['standalone', 'sharded']) {
      const plan = real(`${topology}.${name}.queryPlanner`);
      expect(shape(plan.root)).toBe(shape(real(`${topology}.${name}.executionStats`).root));
      expect(plan).toMatchObject({ executed: false, returned: undefined, docsExamined: undefined });
    }
  });

  it.each(Object.keys(REPLIES).filter(name => name.endsWith('executionStats')))(
    '%s: what the stages examined adds up to the totals',
    name => {
      const plan = real(name);
      const nodes = nodesOf(plan.root);
      const total = (field: 'docsExamined' | 'keysExamined') =>
        nodes.reduce((all, node) => all + (node[field] ?? 0), 0);
      expect(plan.executed).toBe(true);
      expect(total('docsExamined')).toBe(plan.docsExamined);
      expect(total('keysExamined')).toBe(plan.keysExamined);
      expect(plan.returned).toBeTypeOf('number');
      expect(plan.timeMs).toBeTypeOf('number');
      expect(nodes.map(node => node.stage)).not.toContain('UNKNOWN');
    }
  );

  it('reads an index scan', () => {
    expect(stage(real('standalone.ixscan.executionStats'), 'IXSCAN')).toMatchObject({
      indexName: 'g_1_n_1',
      indexBounds: [
        { field: 'g', ranges: ['[3, 3]'] },
        { field: 'n', ranges: ['(5, inf.0]'] }
      ],
      keysExamined: 70,
      returned: 70,
      flags: []
    });
  });

  it('flags a collection scan that throws most documents away', () => {
    const plan = real('sharded.collscan.executionStats');
    expect(plan.flags).toEqual(['collectionScan', 'examinesManyDocuments']);
    expect(stage(plan, 'COLLSCAN').facts).toContainEqual({
      name: 'filter',
      text: '{ s: { $eq: "x5" } }'
    });
  });

  it('flags a sort in memory', () => {
    const plan = real('replicaSet.sort.executionStats');
    expect(plan.flags).toEqual(['inMemorySort', 'collectionScan']);
    expect(stage(plan, 'SORT').facts).toContainEqual({ name: 'sortPattern', text: '{ s: 1 }' });
  });

  it('gives the stages of a slot-based plan their numbers', () => {
    const plan = real('standalone.group.executionStats');
    expect(stage(plan, 'GROUP')).toMatchObject({ returned: 1 });
    expect(stage(plan, 'IXSCAN')).toMatchObject({ returned: 72, keysExamined: 72 });
  });

  it('counts what $lookup examined in the other collection', () => {
    const plan = real('standalone.lookup.executionStats');
    expect(plan).toMatchObject({ returned: 5, docsExamined: 104, keysExamined: 104, flags: [] });
    expect(stage(plan, '$lookup').facts.map(fact => fact.name)).toEqual([
      'definition',
      'indexesUsed'
    ]);
  });
});

describe('shapes built by hand', () => {
  it('merges two shards that run different plans', () => {
    const plan = planOf(`{
      queryPlanner: { winningPlan: { stage: "SHARD_MERGE_SORT", sortPattern: { a: 1 }, shards: [
        { shardName: "s1", winningPlan: { stage: "COLLSCAN" }, rejectedPlans: [] },
        { shardName: "s2", winningPlan: { stage: "FETCH", inputStage: { stage: "IXSCAN" } },
          rejectedPlans: [{ stage: "COLLSCAN" }] }
      ] } },
      executionStats: { nReturned: 3, executionTimeMillis: 9, totalDocsExamined: 12, totalKeysExamined: 2,
        executionStages: { stage: "SHARD_MERGE_SORT", nReturned: 3, executionTimeMillis: 9, shards: [
          { shardName: "s2", executionStages: { stage: "FETCH", nReturned: 2, docsExamined: 2,
            inputStage: { stage: "IXSCAN", keysExamined: 2 } } },
          { shardName: "s1", executionStages: { stage: "COLLSCAN", nReturned: 1, docsExamined: 10 } }
        ] } }
    }`);
    expect(shape(plan.root)).toBe('SHARD_MERGE_SORT(SHARD:s1(COLLSCAN), SHARD:s2(FETCH(IXSCAN)))');
    expect(plan.root.children.map(shard => shard.returned)).toEqual([1, 2]);
    expect(plan).toMatchObject({ returned: 3, docsExamined: 12, timeMs: 9 });
    expect(plan.rejectedPlans).toHaveLength(1);
    expect(plan.rejectedPlans[0]).toMatchObject({ shard: 's2', plan: { stage: 'COLLSCAN' } });
  });

  it('puts the merging half of a pipeline above its shards', () => {
    const shard = (docs: number) => `{ stages: [
      { $cursor: { queryPlanner: { winningPlan: { stage: "COLLSCAN" } }, executionStats: {
        totalDocsExamined: ${docs}, totalKeysExamined: 0, executionTimeMillis: ${docs},
        executionStages: { stage: "COLLSCAN", nReturned: ${docs}, docsExamined: ${docs} } } } },
      { $group: { _id: "$a" }, nReturned: 1 }
    ] }`;
    const plan = planOf(`{
      mergeType: "mongos",
      splitPipeline: { shardsPart: [], mergerPart: [{ $mergeCursors: {} }, { $group: { _id: "$$ROOT._id" } }] },
      shards: { s1: ${shard(5)}, s2: ${shard(7)} }
    }`);
    expect(shape(plan.root)).toBe(
      '$group($mergeCursors(SHARD_MERGE(SHARD:s1($group(COLLSCAN)), SHARD:s2($group(COLLSCAN)))))'
    );
    expect(stage(plan, 'SHARD_MERGE')).toMatchObject({
      returned: 2,
      facts: [{ name: 'mergeType', text: 'mongos' }]
    });
    // The merging half has no numbers.
    expect(plan).toMatchObject({ docsExamined: 12, timeMs: 7, returned: undefined });
  });

  it('reads slot stages with several inputs and adds up what they examined', () => {
    const plan = planOf(`{
      queryPlanner: { winningPlan: { queryPlan: {
        stage: "EQ_LOOKUP", planNodeId: 2, strategy: "NestedLoopJoin", foreignCollection: "db.b",
        inputStage: { stage: "COLLSCAN", planNodeId: 1 }
      } } },
      executionStats: { nReturned: 4, totalDocsExamined: 44, totalKeysExamined: 0, executionStages: {
        stage: "nlj", planNodeId: 2, nReturned: 4,
        outerStage: { stage: "scan", planNodeId: 1, nReturned: 4, numReads: 4 },
        innerStage: { stage: "scan", planNodeId: 2, nReturned: 9, numReads: 40 }
      } }
    }`);
    expect(plan.root).toMatchObject({ returned: 4, docsExamined: 40, flags: ['collectionScan'] });
    expect(stage(plan, 'COLLSCAN')).toMatchObject({ returned: 4, docsExamined: 4 });
  });

  it('keeps every input of an OR', () => {
    const plan = planOf(`{ queryPlanner: { winningPlan: { stage: "FETCH", inputStage: {
      stage: "OR", inputStages: [{ stage: "IXSCAN" }, { stage: "IXSCAN" }] } } } }`);
    expect(shape(plan.root)).toBe('FETCH(OR(IXSCAN, IXSCAN))');
  });

  it('tells a sort that spilled to disk from one in memory', () => {
    const find = planOf(`{ queryPlanner: { winningPlan: { stage: "SORT" } },
      executionStats: { executionStages: { stage: "SORT", usedDisk: true, spills: 3 } } }`);
    expect(find.flags).toEqual(['sortSpilledToDisk']);
    expect(find.root.facts).toContainEqual({ name: 'spills', text: '3' });
    const pipeline = planOf(`{ stages: [{ $sort: { sortKey: { a: 1 } }, usedDisk: true }] }`);
    expect(pipeline.flags).toEqual(['sortSpilledToDisk']);
  });

  it('flags a $lookup that scans the other collection', () => {
    const plan = planOf(`{ stages: [{ $lookup: { from: "b" }, collectionScans: 3 }] }`);
    expect(plan.flags).toEqual(['collectionScan']);
  });

  it('shows the explained pipeline of $unionWith', () => {
    const plan = planOf(`{ stages: [
      { $cursor: { queryPlanner: { winningPlan: { stage: "COLLSCAN" } } } },
      { $unionWith: { coll: "b", pipeline: [
        { $cursor: { queryPlanner: { winningPlan: { stage: "EOF" } } } }] } }
    ] }`);
    expect(shape(plan.root)).toBe('$unionWith(COLLSCAN, UNION:b(EOF))');
  });

  it('says why the explained query failed', () => {
    const plan = planOf(`{ queryPlanner: { winningPlan: { stage: "COLLSCAN" } }, executionStats: {
      executionSuccess: false, errorMessage: "operation exceeded time limit",
      executionStages: { stage: "COLLSCAN" } } }`);
    expect(plan.error).toBe('operation exceeded time limit');
  });

  it('says why the query failed on a shard, which a router tells nowhere else', () => {
    const plan = planOf(`{ queryPlanner: { winningPlan: { stage: "SINGLE_SHARD",
      shards: [{ shardName: "s1", winningPlan: { stage: "COLLSCAN" } }] } },
      executionStats: { nReturned: 7, executionStages: { stage: "SINGLE_SHARD", shards: [
        { shardName: "s1", executionSuccess: false, errorMessage: "operation exceeded time limit",
          executionStages: { stage: "COLLSCAN" } }] } } }`);
    expect(plan.error).toBe('operation exceeded time limit');
  });

  it('does not take a projected field called "stage" for a stage', () => {
    const plan = planOf(`{ queryPlanner: { winningPlan: { stage: "PROJECTION_DEFAULT",
      transformBy: { stage: "$phase" }, inputStage: { stage: "COLLSCAN" } } } }`);
    expect(shape(plan.root)).toBe('PROJECTION_DEFAULT(COLLSCAN)');
  });
});

describe('shapes it does not know', () => {
  it('names an unknown stage with its fields and inputs', () => {
    const plan = planOf(`{ queryPlanner: { winningPlan: { stage: "WARP", speed: 9, isLazy: false,
      leftStage: { stage: "IXSCAN" } } } }`);
    expect(plan.root).toMatchObject({ stage: 'WARP', facts: [{ name: 'speed', text: '9' }] });
    expect(shape(plan.root)).toBe('WARP(IXSCAN)');
  });

  it.each([
    ['{}', []],
    ['{ ok: 1, plan: { fast: true } }', [{ name: 'plan', text: '{ fast: true }' }]],
    ['{ queryPlanner: {} }', []],
    ['{ queryPlanner: { winningPlan: { shards: [{}] } }, executionStats: 5 }', []],
    ['{ stages: [{}] }', [{ name: 'definition', text: '{}' }]],
    ['{ shards: { s1: "gone" } }', []]
  ])('%s is still a tree', (text, facts) => {
    const plan = planOf(text);
    expect(plan.root.facts).toEqual(facts);
    expect(nodesOf(plan.root).some(node => node.stage === 'UNKNOWN')).toBe(true);
  });

  it('takes a reply that is no document', () => {
    expect(readExplainPlan({ kind: 'string', value: 'no' }).root).toMatchObject({
      stage: 'UNKNOWN',
      facts: [{ name: 'reply', text: 'no' }]
    });
  });
});
