import { describe, it, expect } from 'vitest';
import { dialectRendererPack } from '@host/renderer/dialectPacks';
import { severity, buildTree, isSqliteQueryPlan } from './planView';

const f = (name: string) => ({ name, type: 'INTEGER', nullable: true });

describe('isSqliteQueryPlan', () => {
  it('matches the exact EXPLAIN QUERY PLAN column signature for sqlite/d1', () => {
    const cols = [f('id'), f('parent'), f('notused'), f('detail')];
    expect(isSqliteQueryPlan(cols)).toBe(true);
    expect(dialectRendererPack('sqlite')?.results.planView?.matches(cols)).toBe(true);
    expect(dialectRendererPack('d1')?.results.planView?.matches(cols)).toBe(true);
  });
  it('does not hijack a same-shaped result from another dialect', () => {
    const cols = [f('id'), f('parent'), f('notused'), f('detail')];
    expect(dialectRendererPack('postgresql')?.results.planView).toBeUndefined();
    expect(dialectRendererPack('duckdb')?.results.planView?.matches(cols)).toBe(false);
    expect(dialectRendererPack('')?.results.planView).toBeUndefined();
  });
  it('rejects a 4-column result missing "notused"', () => {
    expect(isSqliteQueryPlan([f('id'), f('parent'), f('name'), f('detail')])).toBe(false);
  });
  it('rejects a normal SELECT', () => {
    expect(isSqliteQueryPlan([f('id'), f('name')])).toBe(false);
  });
});

describe('severity', () => {
  it('flags a bare SCAN as a warning', () => {
    expect(severity('SCAN users')).toBe('warn');
  });
  it('treats an indexed SCAN as ok', () => {
    expect(severity('SCAN users USING COVERING INDEX ix_users_email')).toBe('ok');
  });
  it('flags USE TEMP B-TREE', () => {
    expect(severity('USE TEMP B-TREE FOR ORDER BY')).toBe('warn');
  });
  it('treats SEARCH as info', () => {
    expect(severity('SEARCH users USING INDEX ix (email=?)')).toBe('info');
  });
});

describe('buildTree', () => {
  it('nests children under their parent id', () => {
    const tree = buildTree([
      { id: 2, parent: 0, detail: 'SCAN a' },
      { id: 3, parent: 2, detail: 'USE TEMP B-TREE' },
      { id: 4, parent: 0, detail: 'SEARCH b' }
    ]);
    expect(tree.map(n => n.id)).toEqual([2, 4]);
    expect(tree[0].children.map(n => n.id)).toEqual([3]);
  });
});
