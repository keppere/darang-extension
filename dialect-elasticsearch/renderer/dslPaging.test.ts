import { describe, expect, it } from 'vitest';
import { nextDslPage } from './dslPaging';

describe('nextDslPage', () => {
  const page = (query: string, loaded: number) => {
    const next = nextDslPage(query, loaded);
    return next === undefined ? undefined : (JSON.parse(next.slice(next.indexOf('{'))) as object);
  };

  it('asks for the documents after the loaded ones', () => {
    expect(page('{"query":{"match_all":{}},"size":200}', 400)).toEqual({
      query: { match_all: {} },
      size: 200,
      from: 400
    });
    expect(page('{"from":5}', 10)).toEqual({ from: 15, size: 10 });
    expect(nextDslPage('GET items/_search\n{"size":2}', 2)).toMatch(/^GET items\/_search\n\{/);
  });

  it('keeps the numbers of the request as they are', () => {
    expect(nextDslPage('{"query":{"term":{"id":9007199254740993}}}', 10)).toContain(
      '9007199254740993'
    );
  });

  it.each([
    ['a page that was not full', '{"size":200}', 150],
    ['no documents', '{"size":200}', 0],
    ['a search for no documents', '{"size":0}', 5],
    ['the end of what the server pages through', '{"size":200}', 10_000],
    ['another request', 'GET items/_count\n{}', 10],
    ['a query string', 'GET items/_search?size=5\n{}', 10],
    ['text that is no JSON', '{"size":', 10]
  ])('has no next page after %s', (_name, query, loaded) => {
    expect(nextDslPage(query, loaded)).toBeUndefined();
  });
});
