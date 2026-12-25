import { afterEach, beforeEach, expect, it } from 'vitest';
import { MAX_FORMATTED_BYTES } from '@ext/http/shared/bodyFormat';
import { closeServers, serve, startEngine } from './testing/engineHarness';

let engine: Awaited<ReturnType<typeof startEngine>>;
beforeEach(async () => {
  engine = await startEngine();
});
afterEach(async () => {
  closeServers();
  await engine.stop();
});

const SECRET = 'hunter2';

async function replyIdOf(body: string): Promise<string> {
  const base = await serve((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(body);
  });
  const outcome = await engine.send(
    { url: `${base}/x` },
    { baseUrl: base, secrets: [{ id: 's', name: 'token', value: SECRET }] },
    { maxBodyBytes: MAX_FORMATTED_BYTES * 2 }
  );
  if (outcome.kind !== 'reply') throw new Error(JSON.stringify(outcome));
  return outcome.reply.replyId;
}

it('reads a list of a reply as rows, with its secrets masked', async () => {
  const replyId = await replyIdOf(`{"keys":[{"id":1,"key":"${SECRET}"}],"ids":[1.10]}`);
  expect(await engine.call('read-table', { replyId })).toMatchObject({
    ok: true,
    path: '$.keys',
    columns: ['id', 'key'],
    rows: [['1', '"••••"']]
  });
  expect(await engine.call('read-table', { replyId, path: '$.ids' })).toMatchObject({
    rows: [['1.10']]
  });
});

it('refuses a body that is too long, and one that is gone', async () => {
  const replyId = await replyIdOf(`["${'x'.repeat(MAX_FORMATTED_BYTES)}"]`);
  expect(await engine.call('read-table', { replyId })).toEqual({ ok: false, reason: 'too-large' });
  await expect(engine.call('read-table', { replyId: 'gone' })).rejects.toThrow('no longer kept');
});
