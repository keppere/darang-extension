// 1.6.0 UAT R-5 on a live server: a new document keeps the mapped types of fields the grid sends as text.
//   ES_TEST_PORT=19200 npx vitest run extensions/dialect-elasticsearch/worker/ElasticsearchAdapter.dmlTypes.integration.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from '@elastic/elasticsearch';
import { ElasticsearchAdapter } from './ElasticsearchAdapter';

const port = Number(process.env.ES_TEST_PORT ?? 9200);
const node = `http://127.0.0.1:${port}`;
const INDEX = 'darang_test_dml_types';

async function reachable(): Promise<boolean> {
  const client = new Client({ node, maxRetries: 0, requestTimeout: 1000 });
  try {
    return Boolean(await client.ping());
  } catch {
    return false;
  } finally {
    await client.close().catch(() => undefined);
  }
}

describe.runIf(await reachable())('ElasticsearchAdapter: writes keep the mapped types', () => {
  const client = new Client({ node });
  const adapter = new ElasticsearchAdapter();

  beforeAll(async () => {
    await client.indices.delete({ index: INDEX }, { ignore: [404] });
    await client.indices.create({
      index: INDEX,
      mappings: {
        properties: {
          name: { type: 'keyword' },
          count: { type: 'integer' },
          big: { type: 'long' },
          ratio: { type: 'double' },
          active: { type: 'boolean' },
          meta: { properties: { n: { type: 'integer' } } }
        }
      }
    });
    await adapter.connect(
      {
        id: 'es-dml-types',
        name: 'es',
        host: '127.0.0.1',
        port,
        user: '',
        dialect: 'elasticsearch'
      },
      ''
    );
  });

  afterAll(async () => {
    await adapter.disconnect();
    await client.indices.delete({ index: INDEX }, { ignore: [404] });
    await client.close();
  });

  it('stores numbers and booleans typed as text as numbers and booleans', async () => {
    const res = await adapter.insertRow('', INDEX, {
      name: 'Bob',
      count: '20',
      big: '9007199254740993',
      ratio: '0.5',
      active: 'false',
      'meta.n': '7'
    });
    const doc = await client.get<Record<string, unknown>>({
      index: INDEX,
      id: String(res.insertId)
    });
    expect(doc._source).toEqual({
      name: 'Bob',
      count: 20,
      big: '9007199254740993',
      ratio: 0.5,
      active: false,
      meta: { n: 7 }
    });
  });
});
