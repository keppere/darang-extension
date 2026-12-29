// Saves on a live server, read back as the server stored them.
//   ES_TEST_PORT=19200 npx vitest run extensions/dialect-elasticsearch/worker/ElasticsearchAdapter.save.integration.test.ts
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ElasticsearchAdapter } from './ElasticsearchAdapter';

const port = Number(process.env.ES_TEST_PORT ?? 9200);
const node = `http://127.0.0.1:${port}`;
const [A, B, ALIAS] = ['darang_test_save_a', 'darang_test_save_b', 'darang_test_save'];

async function send(method: string, path: string, body?: unknown): Promise<string> {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const answer = await fetch(`${node}/${path}`, {
    method,
    body: text,
    headers: { 'content-type': 'application/json' }
  });
  return answer.text();
}
const stored = (path: string) => send('GET', path.replace('/', '/_source/'));

async function connected(atPort = port): Promise<ElasticsearchAdapter> {
  const adapter = new ElasticsearchAdapter();
  const config = { id: 'es-save', name: 'es', host: '127.0.0.1', port: atPort, user: '' };
  await adapter.connect({ ...config, dialect: 'elasticsearch' }, '');
  return adapter;
}

const isThere = await fetch(node).then(
  r => r.ok,
  () => false
);

describe.runIf(isThere)('ElasticsearchAdapter: saving documents', () => {
  const removeIndexes = () => send('DELETE', `${A},${B}?ignore_unavailable=true`);

  beforeEach(async () => {
    await removeIndexes();
    const mappings = {
      properties: { t: { type: 'text' }, l: { type: 'long' }, b: { type: 'boolean' } }
    };
    for (const index of [A, B]) await send('PUT', index, { mappings });
    await send('POST', '_aliases', {
      actions: [
        { add: { index: A, alias: ALIAS } },
        { add: { index: B, alias: ALIAS, is_write_index: true } }
      ]
    });
  });
  afterAll(removeIndexes);

  /** The row of a document as the grid has it, and its save. */
  async function row(adapter: ElasticsearchAdapter, target: string, id: string) {
    const { rows, fields } = await adapter.query(
      `GET ${target}/_search\n{"query":{"ids":{"values":["${id}"]}}}`,
      [],
      '',
      undefined,
      undefined,
      'dsl'
    );
    const context = await adapter.buildEditabilityContext(fields);
    const { pkColumns } = Object.values(context.tables)[0];
    const found = rows.find(r => r._index === A) ?? {};
    const keys = Object.fromEntries(pkColumns.map(name => [name, found[name]]));
    const version = {
      seqNo: found._seq_no as number,
      primaryTerm: found._primary_term as number
    };
    return {
      update: (values: Record<string, unknown>) =>
        adapter.updateRow('', target, keys, values, version),
      remove: () => adapter.deleteRow('', target, keys, version)
    };
  }

  it('changes one field and leaves the rest of the document as it was written', async () => {
    await send('PUT', `${A}/_doc/1?refresh`, '{"l":9007199254740993,"n":1.10,"p.q":1,"t":"a"}');
    const adapter = await connected();
    await (await row(adapter, A, '1')).update({ t: '[1,2]', b: 1 });
    expect(await stored(`${A}/1`)).toBe(
      '{"l":9007199254740993,"n":1.10,"p.q":1,"t":"[1,2]","b":true}'
    );
    await adapter.disconnect();
  });

  it('edits and deletes the document of the row, not one with its id in another index', async () => {
    for (const index of [A, B]) await send('PUT', `${index}/_doc/1?refresh`, { t: index });
    const adapter = await connected();
    const saved = await (await row(adapter, ALIAS, '1')).update({ t: 'edited' });
    expect(saved.affectedRows).toBe(1);
    expect([await stored(`${A}/1`), await stored(`${B}/1`)]).toEqual([
      '{"t":"edited"}',
      `{"t":"${B}"}`
    ]);
    await (await row(adapter, ALIAS, '1')).remove();
    expect(await stored(`${B}/1`)).toBe(`{"t":"${B}"}`);
    expect(await stored(`${A}/1`)).toContain('resource_not_found');
    await adapter.disconnect();
  });

  it('finds a document by its routing', async () => {
    await send('PUT', `${A}/_doc/1?routing=r1&refresh`, { t: 'a' });
    const adapter = await connected();
    await (await row(adapter, A, '1')).update({ t: 'b' });
    expect(await stored(`${A}/1?routing=r1`)).toBe('{"t":"b"}');
    await adapter.disconnect();
  });

  it('refuses a document someone else changed or deleted', async () => {
    await send('PUT', `${A}/_doc/1?refresh`, { t: 'a' });
    const adapter = await connected();
    const stale = await row(adapter, A, '1');
    await send('PUT', `${A}/_doc/1?refresh`, { t: 'theirs' });
    await expect(stale.update({ t: 'mine' })).rejects.toMatchObject({ code: 'ES_CONFLICT' });
    expect(await stored(`${A}/1`)).toBe('{"t":"theirs"}');
    await send('DELETE', `${A}/_doc/1?refresh`);
    await expect(stale.update({ t: 'mine' })).rejects.toMatchObject({
      code: 'ES_DOCUMENT_MISSING'
    });
    await adapter.disconnect();
  });

  it('does not replace a document whose id a new one has', async () => {
    await send('PUT', `${A}/_doc/keep?refresh`, { t: 'precious' });
    const adapter = await connected();
    await expect(adapter.insertRow('', A, { _id: 'keep', t: 'x' })).rejects.toThrow(/already has/);
    expect(await stored(`${A}/keep`)).toBe('{"t":"precious"}');
    await adapter.insertRow('', A, { _id: 'new', t: 'x', l: null, b: 'false' });
    expect(await stored(`${A}/new`)).toBe('{"t":"x","b":false}');
    await adapter.disconnect();
  });

  it('sends a write once when its answer is lost', async () => {
    let writes = 0;
    const proxy: Server = createServer((incoming, answer) => {
      const isWrite = incoming.url?.includes('/_doc') || incoming.url?.includes('/_create');
      const onward = request(
        {
          port,
          host: '127.0.0.1',
          path: incoming.url,
          method: incoming.method,
          headers: incoming.headers
        },
        reply => {
          if (isWrite) {
            writes += 1;
            reply.resume().on('end', () => incoming.socket.destroy());
          } else {
            answer.writeHead(reply.statusCode ?? 500, reply.headers);
            reply.pipe(answer);
          }
        }
      );
      incoming.pipe(onward);
    });
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
    const adapter = await connected((proxy.address() as AddressInfo).port);
    await expect(adapter.insertRow('', A, { t: 'once' })).rejects.toThrow();
    expect(writes).toBe(1);
    await adapter.disconnect();
    proxy.close();
  });
});
