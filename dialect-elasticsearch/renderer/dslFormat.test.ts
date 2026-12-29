import { describe, expect, it } from 'vitest';
import { formatDslText } from './dslFormat';

describe('formatDslText', () => {
  it('indents every request and keeps its request line', () => {
    expect(
      formatDslText(`GET /a/_search?size=1 # mine
{"query":{"match_all":{}},"empty":{},"none":[],"list":[1,{"b":null}]}
# next
POST /b/_search
{"query":{"term":{"c":"x, y: {z}"}}}`)
    ).toBe(`GET /a/_search?size=1 # mine
{
  "query": {
    "match_all": {}
  },
  "empty": {},
  "none": [],
  "list": [
    1,
    {
      "b": null
    }
  ]
}

# next
POST /b/_search
{
  "query": {
    "term": {
      "c": "x, y: {z}"
    }
  }
}`);
  });

  it('keeps numbers, keys and strings as typed (ES-38)', () => {
    expect(
      formatDslText('{"big":9007199254740993,"boost":1.0,"2":1e3,"1":"\\u0041","1":"""a "b\\d"""}')
    ).toBe(
      '{\n  "big": 9007199254740993,\n  "boost": 1.0,\n  "2": 1e3,\n  "1": "\\u0041",\n  "1": """a "b\\d"""\n}'
    );
  });

  it.each([
    ['a request without a body', 'GET /_cat/nodes?v'],
    ['a body that is no JSON', 'GET /a/_search\n{"a":}'],
    ['a body with comments', 'GET /a/_search\n{"a":1} // one'],
    ['a bulk body, which is one value per line', 'POST /_bulk\n{"delete":{"_id":"1"}}'],
    ['a text of comments', '# nothing here']
  ])('leaves %s as it is', (_what, text) => {
    expect(formatDslText(text)).toBe(text);
  });
});
