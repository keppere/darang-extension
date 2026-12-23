// ──────────────────────────────────────────────
// planDiff.types.ts — Semantic plan normalization & diff types
// Bundled into main process: no DOM, no React imports
// ──────────────────────────────────────────────

export type PlanShiftType = 'improvement' | 'regression' | 'neutral';

export interface NormalizedPlanNode {
  id: string;
  parentId?: string | null;
  op: string;
  logicalOp?: string;
  relation?: string;
  alias?: string;
  indexName?: string;
  joinType?: string;
  filter?: string;
  predicate?: string;
  subtreeCost: number;
  operatorCost: number;
  estRows: number;
  actualRows?: number;
  actualLoops?: number;
  warnings: string[];
  children: NormalizedPlanNode[];
}

export interface PlanDelta {
  costDelta: number;
  costDeltaPct: number;
  subtreeCostDelta: number;
  subtreeCostDeltaPct: number;
  rowsDelta: number;
  rowsDeltaPct: number;
  actualRowsDelta?: number;
  actualRowsDeltaPct?: number;
  opChanged: boolean;
  indexChanged: boolean;
}

export interface NodeMatch {
  nodeA: NormalizedPlanNode;
  nodeB: NormalizedPlanNode;
  similarity: number;
  delta: PlanDelta;
}

export interface OperatorShift {
  relation?: string;
  alias?: string;
  fromOp: string;
  toOp: string;
  fromIndex?: string;
  toIndex?: string;
  type: PlanShiftType;
  nodeAId: string;
  nodeBId: string;
}

export interface PlanDiffSummary {
  costA: number;
  costB: number;
  costDelta: number;
  costDeltaPct: number;
  rowsA: number;
  rowsB: number;
  rowsDelta: number;
  rowsDeltaPct: number;
  actualRowsA?: number;
  actualRowsB?: number;
  actualRowsDelta?: number;
  actualRowsDeltaPct?: number;
  totalNodesA: number;
  totalNodesB: number;
  matchedNodes: number;
  matchedFraction: number;
  structuralDivergence: boolean;
}

export interface PlanDiffResult {
  matches: NodeMatch[];
  added: NormalizedPlanNode[];
  removed: NormalizedPlanNode[];
  unmatchedA: NormalizedPlanNode[];
  unmatchedB: NormalizedPlanNode[];
  operatorShifts: OperatorShift[];
  summary: PlanDiffSummary;
}
