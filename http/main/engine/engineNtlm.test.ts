import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpAuth } from '@ext/http/shared/collection.types';
import type { HttpReply } from '@ext/http/shared/send.types';
import type { EngineOutcome } from './protocol';
import { closeServers, serve, startEngine } from './testing/engineHarness';
import { NTLM, NTLM_SECRETS, ntlmListener } from './testing/ntlmServer';

const environment = (baseUrl: string) => ({ baseUrl, secrets: NTLM_SECRETS });

let engine: Awaited<ReturnType<typeof startEngine>>;
beforeEach(async () => {
  engine = await startEngine();
});
afterEach(async () => {
  closeServers();
  await engine.stop();
});

function replyOf(outcome: EngineOutcome): HttpReply {
  if (outcome.kind !== 'reply') throw new Error(`no reply: ${JSON.stringify(outcome)}`);
  return outcome.reply;
}

async function ntlmServer(options?: Parameters<typeof ntlmListener>[0]) {
  const { listener, seen } = ntlmListener(options);
  return { url: await serve(listener), seen };
}

describe('NTLM', () => {
  it('signs one connection in, and sends the body only then', async () => {
    const { url, seen } = await ntlmServer();
    const outcome = await engine.send(
      { url, method: 'POST', body: { kind: 'json', text: '{"a":1}' }, auth: NTLM },
      environment(url)
    );
    const reply = replyOf(outcome);
    expect(reply.status).toBe(200);
    expect(seen.map(({ step, body }) => [step, body])).toEqual([
      ['negotiate', ''],
      ['authenticate', '{"a":1}']
    ]);
    expect(seen[1].connection).toBe(seen[0].connection);
    expect(reply.hops.map(hop => hop.status)).toEqual([401, 200]);
    const { text } = await engine.call('read', {
      replyId: reply.replyId,
      start: 0,
      length: 1000
    });
    expect(text).toBe('hello ada, ••••');
    expect(JSON.stringify(reply)).not.toMatch(/NTLM T/);
  });

  it('starts over after a redirect', async () => {
    const { url, seen } = await ntlmServer({ landing: '/in' });
    const reply = replyOf(await engine.send({ url: `${url}/`, auth: NTLM }, environment(url)));
    expect(reply.status).toBe(200);
    expect(seen.map(({ step }) => step)).toEqual([
      'negotiate',
      'authenticate',
      'negotiate',
      'authenticate'
    ]);
  });

  it('shows the refusal of a wrong password, and of a server that closes the connection', async () => {
    const wrong = await ntlmServer();
    const auth = { ...NTLM, username: 'bob' } as HttpAuth;
    const refused = replyOf(await engine.send({ url: wrong.url, auth }, environment(wrong.url)));
    expect(refused.status).toBe(401);
    expect(wrong.seen).toHaveLength(2);
    const closing = await ntlmServer({ closes: true });
    const reply = replyOf(
      await engine.send({ url: closing.url, auth: NTLM }, environment(closing.url))
    );
    expect(reply.status).toBe(401);
    expect(closing.seen).toHaveLength(2);
  });

  it('sends the whole request again to a server that asks for nothing', async () => {
    const bodies: string[] = [];
    const url = await serve((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        bodies.push(Buffer.concat(chunks).toString());
        response.end('ok');
      });
    });
    const body = { kind: 'json', text: '{}' } as const;
    replyOf(await engine.send({ url, method: 'POST', body, auth: NTLM }, environment(url)));
    replyOf(await engine.send({ url, auth: NTLM }, environment(url)));
    expect(bodies).toEqual(['', '{}', '']);
  });

  it('sends an empty body once to a server that asks for nothing', async () => {
    let count = 0;
    const url = await serve((_request, response) => {
      count++;
      response.end('ok');
    });
    const body = { kind: 'text', text: '' } as const;
    replyOf(await engine.send({ url, method: 'POST', body, auth: NTLM }, environment(url)));
    expect(count).toBe(1);
  });
});
