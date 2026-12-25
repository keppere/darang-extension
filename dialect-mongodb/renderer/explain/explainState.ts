// ──────────────────────────────────────────────
// explainState.ts: the state of one Explain tab for one query, as a pure reducer. A request has an id, and an answer whose
// id is no longer the current one changes nothing. `useExplain` runs whatever request the state holds.
// ──────────────────────────────────────────────

import type { MongoExplainMode } from '@ext/dialect-mongodb/shared/explainOps';
import type { ExplainPlan } from '@ext/dialect-mongodb/shared/explainPlan';
import type { MongoValue } from '@ext/dialect-mongodb/shared/mongoValue';

/** `confirmed`: the user agreed to what running the query does. */
interface ExplainAsk {
  readonly mode: MongoExplainMode;
  readonly confirmed: boolean;
}

export type ExplainLoad =
  | { readonly kind: 'idle' }
  | (ExplainAsk & { readonly kind: 'loading'; readonly id: number })
  | { readonly kind: 'stopped' }
  | { readonly kind: 'failed'; readonly message: string };

export interface ExplainAnswer {
  readonly mode: MongoExplainMode;
  readonly reply: MongoValue;
  readonly plan: ExplainPlan;
}

export interface ExplainState {
  readonly load: ExplainLoad;
  /** Stays on screen while the query is explained again, or when that fails. */
  readonly answer?: ExplainAnswer;
  readonly lastId: number;
}

export type ExplainAction =
  | (ExplainAsk & { readonly type: 'explain' })
  | { readonly type: 'stop' }
  /** This request was cut off, by a lost connection for one. */
  | { readonly type: 'interrupted'; readonly id: number }
  | {
      readonly type: 'answered';
      readonly id: number;
      readonly answer: Omit<ExplainAnswer, 'mode'>;
    }
  | { readonly type: 'failed'; readonly id: number; readonly message: string };

export const FIRST_EXPLAIN: ExplainState = {
  load: { kind: 'loading', id: 1, mode: 'queryPlanner', confirmed: false },
  lastId: 1
};

/** What a tab goes on with when it is mounted again. A query that runs is never started a second time by that. */
export function resumedExplain(state: ExplainState): ExplainState {
  const { load } = state;
  const wasRunning = load.kind === 'loading' && load.mode === 'executionStats';
  return wasRunning ? { ...state, load: { kind: 'stopped' } } : state;
}

export function explainReducer(state: ExplainState, action: ExplainAction): ExplainState {
  const { load } = state;
  switch (action.type) {
    case 'explain': {
      const { mode, confirmed } = action;
      const id = state.lastId + 1;
      return { ...state, load: { kind: 'loading', id, mode, confirmed }, lastId: id };
    }
    case 'stop':
      return load.kind === 'loading' ? { ...state, load: { kind: 'stopped' } } : state;
    case 'interrupted':
      return isCurrent(load, action.id) ? { ...state, load: { kind: 'stopped' } } : state;
    case 'answered':
      if (!isCurrent(load, action.id)) return state;
      return { ...state, load: { kind: 'idle' }, answer: { mode: load.mode, ...action.answer } };
    case 'failed':
      if (!isCurrent(load, action.id)) return state;
      return { ...state, load: { kind: 'failed', message: action.message } };
    default:
      return action satisfies never;
  }
}

function isCurrent(
  load: ExplainLoad,
  id: number
): load is Extract<ExplainLoad, { kind: 'loading' }> {
  return load.kind === 'loading' && load.id === id;
}
