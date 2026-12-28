import { describe, expect, it } from 'vitest';
import type { ExplainNode } from '@ext/dialect-mongodb/shared/explainPlan';
import { planRows } from './planRows';

const node = (stage: string, ...children: ExplainNode[]): ExplainNode => ({
  stage,
  facts: [],
  indexBounds: [],
  flags: [],
  children
});
const lines = (showsRejected: boolean) =>
  planRows(
    {
      root: node('FETCH', node('OR', node('IXSCAN'), node('IXSCAN'))),
      rejectedPlans: [{ shard: 's1', plan: node('COLLSCAN') }]
    },
    showsRejected
  );

describe('planRows', () => {
  it('puts each stage above the ones that feed it, every line with an id of its own', () => {
    const rows = lines(false);
    expect(rows.map(row => [row.kind === 'stage' && row.node.stage, row.depth])).toEqual([
      ['FETCH', 0],
      ['OR', 1],
      ['IXSCAN', 2],
      ['IXSCAN', 2]
    ]);
    expect(new Set(rows.map(({ id }) => id)).size).toBe(4);
  });

  it('adds the rejected plans under a line that names them', () => {
    expect(lines(true).slice(4)).toMatchObject([
      { kind: 'rejected', name: 'Rejected plan 1 on shard s1', depth: 0 },
      { kind: 'stage', depth: 1, node: { stage: 'COLLSCAN' } }
    ]);
  });
});
