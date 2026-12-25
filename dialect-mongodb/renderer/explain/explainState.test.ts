import { describe, expect, it } from 'vitest';
import { readExplainPlan } from '@ext/dialect-mongodb/shared/explainPlan';
import { mongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import {
  explainReducer,
  FIRST_EXPLAIN,
  resumedExplain,
  type ExplainAction,
  type ExplainState
} from './explainState';

const reply = mongoObject();
const ANSWER = { reply, plan: readExplainPlan(reply) };
const MEASURE: ExplainAction = { type: 'explain', mode: 'executionStats', confirmed: true };

const after = (state: ExplainState, ...actions: ExplainAction[]) =>
  actions.reduce(explainReducer, state);
const planned = after(FIRST_EXPLAIN, { type: 'answered', id: 1, answer: ANSWER });

describe('an Explain tab', () => {
  it('starts with a plan, and runs the query only when asked', () => {
    expect(FIRST_EXPLAIN.load).toMatchObject({ kind: 'loading', mode: 'queryPlanner' });
    expect(planned).toMatchObject({ load: { kind: 'idle' }, answer: { mode: 'queryPlanner' } });
    expect(after(planned, MEASURE)).toMatchObject({
      load: { kind: 'loading', id: 2, mode: 'executionStats', confirmed: true },
      answer: { mode: 'queryPlanner' }
    });
  });

  it('ignores the answer of an earlier request', () => {
    const measuring = after(planned, MEASURE);
    expect(after(measuring, { type: 'answered', id: 1, answer: ANSWER })).toBe(measuring);
    expect(after(measuring, { type: 'failed', id: 1, message: 'late' })).toBe(measuring);
    expect(after(measuring, { type: 'interrupted', id: 1 })).toBe(measuring);
  });

  it('keeps the plan when measuring fails or is stopped', () => {
    const measuring = after(planned, MEASURE);
    const failed = after(measuring, { type: 'failed', id: 2, message: 'too slow' });
    expect(failed).toMatchObject({ load: { kind: 'failed', message: 'too slow' } });
    const stopped = after(measuring, { type: 'stop' });
    expect(stopped.load).toEqual({ kind: 'stopped' });
    expect([failed.answer, stopped.answer]).toEqual([planned.answer, planned.answer]);
    expect(after(stopped, { type: 'stop' })).toBe(stopped);
  });

  it('never runs a query again by itself when it is mounted again', () => {
    expect(resumedExplain(after(planned, MEASURE)).load).toEqual({ kind: 'stopped' });
    expect(resumedExplain(FIRST_EXPLAIN)).toBe(FIRST_EXPLAIN);
    expect(resumedExplain(planned)).toBe(planned);
  });
});
