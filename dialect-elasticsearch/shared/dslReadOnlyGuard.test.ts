import { describe, expect, it } from 'vitest';
import { assessDslReadOnly } from './dslReadOnlyGuard';

describe('assessDslReadOnly', () => {
  it.each([
    '{"size":1}',
    'GET idx/_search/?q=a\n{}',
    '# DELETE idx\nPOST idx/_count',
    'GET _cat/indices?format=json'
  ])('allows %j', text => {
    expect(assessDslReadOnly(text)).toEqual({ allowed: true });
  });

  it.each([
    'DELETE idx',
    'POST idx/_delete_by_query/?conflicts=proceed',
    'POST idx/_doc/_search\n{}',
    'post _bulk\n{}'
  ])('refuses %j and says why', text => {
    const verdict = assessDslReadOnly(text);
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toContain('read-only');
  });
});
