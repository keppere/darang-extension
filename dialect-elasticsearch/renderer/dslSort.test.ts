import { describe, expect, it } from 'vitest';
import { modifyDslSort } from './dslSort';

describe('modifyDslSort', () => {
  it('modifies sort in a bare JSON body', () => {
    const body = JSON.stringify({ query: { match_all: {} } });
    const result = JSON.parse(modifyDslSort(body, 'created_at', 'DESC'));
    expect(result.sort).toEqual([{ created_at: { order: 'desc' } }]);
  });

  it('preserves HTTP method/path request line', () => {
    const dsl = 'GET /orders/_search\n{"query":{"match_all":{}}}';
    const result = modifyDslSort(dsl, 'total', 'ASC');
    expect(result).toContain('GET /orders/_search\n');
    const parsedBody = JSON.parse(result.slice(result.indexOf('\n') + 1));
    expect(parsedBody.sort).toEqual([{ total: { order: 'asc' } }]);
  });

  it('throws when the DSL body is not a JSON object', () => {
    expect(() => modifyDslSort('[]', 'total', 'ASC')).toThrow(
      'DSL query body must be a JSON object'
    );
  });
});
