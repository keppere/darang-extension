import { describe, expect, it } from 'vitest';
import { isDuckdbQueryPlan } from './DuckdbQueryPlan';

describe('isDuckdbQueryPlan', () => {
  const plan = [{ name: 'explain_key' }, { name: 'explain_value' }];

  it('recognises DuckDB EXPLAIN output', () => {
    expect(isDuckdbQueryPlan(plan, 'duckdb')).toBe(true);
  });

  it('needs both the dialect and the exact columns', () => {
    expect(isDuckdbQueryPlan(plan, 'postgresql')).toBe(false);
    expect(isDuckdbQueryPlan(plan, undefined)).toBe(false);
    expect(isDuckdbQueryPlan([{ name: 'explain_key' }], 'duckdb')).toBe(false);
    expect(isDuckdbQueryPlan([{ name: 'a' }, { name: 'b' }], 'duckdb')).toBe(false);
  });
});
