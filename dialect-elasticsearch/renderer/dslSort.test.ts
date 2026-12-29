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

  it('keeps the numbers of the request as typed', () => {
    const sorted = modifyDslSort(
      'GET /a/_search\n{"query":{"term":{"big":9007199254740993}},"min_score":1.0,"sort":["x"]}',
      'n',
      'ASC'
    );
    expect(sorted).toContain('"big": 9007199254740993');
    expect(sorted).toContain('"min_score": 1.0');
    expect(sorted).not.toContain('"x"');
  });

  it('reads comments and a query string, whose own sort would win', () => {
    expect(
      modifyDslSort(
        '# mine\nGET /a/_search?q=n:>1&sort=n:desc // all\n{ /* two */ "size": 2 }',
        'g',
        'DESC'
      )
    ).toBe(
      '# mine\nGET /a/_search?q=n:>1 // all\n{\n  "size": 2,\n  "sort": [\n    {\n      "g": {\n        "order": "desc"\n      }\n    }\n  ]\n}'
    );
    expect(modifyDslSort('GET /a/_search?sort=n', 'g', 'ASC')).toMatch(/^GET \/a\/_search\n\{/);
  });
});
