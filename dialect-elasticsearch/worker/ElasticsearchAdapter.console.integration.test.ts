// The request console and the counts of the tree on a live server (keppere/darang#625).
//   ES_TEST_PORT=19201 npx vitest run extensions/dialect-elasticsearch/worker/ElasticsearchAdapter.console.integration.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { QueryResult } from '@shared/types/query.types';
import { ElasticsearchAdapter } from './ElasticsearchAdapter';

const port = Number(process.env.ES_TEST_PORT ?? 9200);
const node = `http://127.0.0.1:${port}`;
const INDEX = 'darang_test_console_docs';
const NESTED = 'darang_test_console_nested';
const ALIAS = 'darang_test_console_alias';

async function reachable(): Promise<boolean> {
  return fetch(node, { signal: AbortSignal.timeout(1000) }).then(
    res => res.ok,
    () => false
  );
}

async function send(method: string, path: string, body?: string): Promise<string> {
  const res = await fetch(`${node}/${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body
  });
  return res.text();
}

describe.runIf(await reachable())('The request console on a live server', () => {
  const adapter = new ElasticsearchAdapter();
  const run = (text: string, mode: 'dsl' | 'esql' = 'dsl'): Promise<QueryResult> =>
    adapter.query(text, [], undefined, undefined, undefined, mode);

  const removeIndexes = async () => {
    await send('DELETE', `${INDEX}?ignore_unavailable=true`);
    await send('DELETE', `${NESTED}?ignore_unavailable=true`);
  };

  beforeAll(async () => {
    await removeIndexes();
    await send(
      'PUT',
      INDEX,
      '{"mappings":{"properties":{"big":{"type":"long"},"n":{"type":"integer"},"g":{"type":"keyword"},"t":{"type":"text","fields":{"keyword":{"type":"keyword"}}},"bare":{"type":"text"}}}}'
    );
    await send(
      'PUT',
      NESTED,
      '{"mappings":{"properties":{"items":{"type":"nested"},"g":{"type":"keyword"}}}}'
    );
    for (let n = 1; n <= 12; n++) {
      await send(
        'PUT',
        `${INDEX}/_doc/${n}?refresh=true`,
        `{"n":${n},"g":"${n % 2 ? 'odd' : 'even'}","big":900719925474099${n % 2 ? 2 : 3},"t":"t${10 + n}"}`
      );
    }
    await send('PUT', `${NESTED}/_doc/1?refresh=true`, '{"g":"a","items":[{"a":1},{"a":2}]}');
    await send('PUT', `${NESTED}/_doc/2?refresh=true`, '{"g":"b","items":[{"a":3}]}');
    await send(
      'POST',
      '_aliases',
      `{"actions":[{"add":{"index":"${NESTED}","alias":"${ALIAS}","filter":{"term":{"g":"a"}}}}]}`
    );
    await adapter.connect(
      { id: 'es', name: 'es', host: '127.0.0.1', port, user: '', dialect: 'elasticsearch' },
      ''
    );
  });

  afterAll(async () => {
    await adapter.disconnect();
    await removeIndexes();
  });

  it('writes and finds numbers as they are typed (ES-14)', async () => {
    await run(`PUT ${INDEX}/_create/exact?refresh=true\n{"big":9007199254740995,"f":1.10,"n":100}`);
    expect(await send('GET', `${INDEX}/_source/exact`)).toBe(
      '{"big":9007199254740995,"f":1.10,"n":100}'
    );
    const found = await run(
      `GET ${INDEX}/_search\n{"query":{"term":{"big":9007199254740993}},"size":1,"sort":"n"}`
    );
    expect(found.rows).toMatchObject([{ _id: '2', big: '9007199254740993' }]);
    await send('DELETE', `${INDEX}/_doc/exact?refresh=true`);
  });

  it('runs a bulk request, with its last line and its numbers as typed (ES-15)', async () => {
    const result = await run(
      `POST _bulk?refresh=true
{"index":{"_index":"${INDEX}","_id":"b1"}}
{"big":9007199254740997,"n":101}
# the next one goes again
{"delete":{"_index":"${INDEX}","_id":"b1"}}`
    );
    expect(result.rows).toMatchObject([
      { action: 'index', result: 'created' },
      { action: 'delete', result: 'deleted' }
    ]);
  });

  it('shows the answer of every search of an _msearch (ES-15)', async () => {
    const result = await run(
      `GET ${INDEX}/_msearch
{}
{"query":{"term":{"n":1}}}
{"index":"darang_test_console_missing"}
{}
{}
{"size":0,"aggs":{"g":{"terms":{"field":"g"}}}}`
    );
    expect(result.rows).toMatchObject([{ _id: '1', n: 1 }]);
    const [missing, groups] = result.additionalResults ?? [];
    expect(missing.rows).toMatchObject([{ status: 404 }]);
    expect(missing.messages?.[0]).toContain('no such index');
    expect(groups.rows).toMatchObject([
      { aggregation: 'g', key: 'even', doc_count: 6 },
      { aggregation: 'g', key: 'odd', doc_count: 6 }
    ]);
  });

  it('sends the query string of a search, and keeps its rows editable (ES-16)', async () => {
    const result = await run(`GET ${INDEX}/_search/?size=2&q=n:>5&sort=n:desc`);
    expect(result.rows).toMatchObject([
      { _id: '12', _index: INDEX, _primary_term: 1 },
      { _id: '11', _index: INDEX, _primary_term: 1 }
    ]);
    const filtered = await run(`GET ${INDEX}/_search?filter_path=hits.total`);
    expect(filtered.rows).toEqual([{ hits: { total: { value: 12, relation: 'eq' } } }]);
  });

  it('shows aggregations next to the hits, and how many documents there are (ES-17, ES-18)', async () => {
    const result = await run(
      `GET ${INDEX}/_search\n{"size":2,"aggs":{"g":{"terms":{"field":"g"}},"top":{"max":{"field":"n"}}}}`
    );
    expect(result.rows).toHaveLength(2);
    expect(result.messages?.[0]).toContain('2 of 12 documents');
    expect(result.additionalResults).toHaveLength(1);
    expect(result.additionalResults?.[0].rows).toMatchObject([
      { aggregation: 'g', key: 'even' },
      { aggregation: 'g', key: 'odd' },
      { aggregation: 'top', value: 12 }
    ]);
  });

  it('says when ES|QL stopped at a limit nobody wrote (ES-18)', async () => {
    const lines = Array.from({ length: 1005 }, (_, n) => `{"index":{}}\n{"n":${n}}`).join('\n');
    const many = 'darang_test_console_many';
    await send('DELETE', `${many}?ignore_unavailable=true`);
    try {
      await run(`POST ${many}/_bulk?refresh=true\n${lines}`);
      const cut = await run(`FROM ${many} | KEEP n`, 'esql');
      expect(cut.rows).toHaveLength(1000);
      expect(cut.messages?.[0]).toContain('1,000');
      const counted = await run(`FROM ${many} | STATS c = COUNT(*)`, 'esql');
      expect(counted.messages).toBeUndefined();
    } finally {
      await send('DELETE', many);
    }
  });

  it('takes comments and triple quoted strings (ES-20)', async () => {
    const result = await run(
      `# the first ones
GET ${INDEX}/_search // by hand
{
  /* DELETE ${INDEX} */
  "size": 1, # one is enough
  "query": { "query_string": { "query": """n:1 AND g:"odd" """ } } // a "quoted" word
}`
    );
    expect(result.rows).toMatchObject([{ _id: '1' }]);
  });

  it('sorts by the keyword subfield of a text field, and says so', async () => {
    const byBody = await run(
      `GET ${INDEX}/_search\n{"size":1,"query":{"range":{"big":{"gte":9007199254740993}}},"sort":[{"t":{"order":"desc"}},"n"]}`
    );
    expect(byBody.rows).toMatchObject([{ _id: '12' }]);
    expect(byBody.messages?.[0]).toContain('"t.keyword"');
    const byParameter = await run(`GET ${INDEX}/_search?sort=t:desc&size=1`);
    expect(byParameter.rows).toMatchObject([{ _id: '12' }]);
    await expect(run(`GET ${INDEX}/_search\n{"sort":["bare"]}`)).rejects.toThrow(/fielddata/i);
  });

  it('counts documents, not their nested objects, and those an alias shows (ES-36)', async () => {
    const tables = new Map((await adapter.getTables('')).map(table => [table.name, table]));
    expect(tables.get(NESTED)?.rowCount).toBe(2);
    expect(tables.get(ALIAS)?.rowCount).toBe(1);
    expect(tables.get(INDEX)?.rowCount).toBe(12);
  });
});
