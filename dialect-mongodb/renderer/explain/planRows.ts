// ──────────────────────────────────────────────
// planRows.ts: a plan as the lines of the Explain tab: the result on top, and below each stage the ones that feed it.
// ──────────────────────────────────────────────

import type {
  ExplainNode,
  ExplainPlan,
  ExplainRejectedPlan
} from '@ext/dialect-mongodb/shared/explainPlan';

export type PlanRow = { readonly id: string; readonly depth: number } & (
  | { readonly kind: 'stage'; readonly node: ExplainNode }
  /** Above the stages of a plan the server did not take. */
  | { readonly kind: 'rejected'; readonly name: string }
);

function stageRows(node: ExplainNode, id: string, depth: number): PlanRow[] {
  return [
    { kind: 'stage', id, depth, node },
    ...node.children.flatMap((child, at) => stageRows(child, `${id}.${at}`, depth + 1))
  ];
}

export function planRows(
  { root, rejectedPlans }: Pick<ExplainPlan, 'root' | 'rejectedPlans'>,
  showsRejected: boolean
): PlanRow[] {
  const rejected = ({ shard, plan }: ExplainRejectedPlan, at: number): PlanRow[] => {
    const id = `rejected${at}`;
    const name = `Rejected plan ${at + 1}${shard ? ` on shard ${shard}` : ''}`;
    return [{ kind: 'rejected', id, depth: 0, name }, ...stageRows(plan, `${id}.0`, 1)];
  };
  return [...stageRows(root, 'plan', 0), ...(showsRejected ? rejectedPlans.flatMap(rejected) : [])];
}
