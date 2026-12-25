import { describe, expect, it, vi } from 'vitest';
import { parseEnvironment, type HttpEnvironment } from '../shared/environment';
import type { HttpSendRequest } from '../shared/send.types';
import { createRequestRunner } from './requestRunner';

function environment(): HttpEnvironment {
  const parsed = parseEnvironment({
    baseUrl: 'https://api.example.com',
    secrets: [{ id: 's1', name: 'key', value: 'hidden-value' }]
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.environment;
}

const sending = (url: string, more: Partial<HttpSendRequest> = {}): HttpSendRequest => ({
  sendId: 'a',
  environmentId: 'e1',
  request: { method: 'GET', url, params: [], headers: [] },
  collectionVariables: [{ id: 'v', name: 'path', value: 'items' }],
  ...more
});

function runner(openEnvironment = async () => environment()) {
  const engine = {
    call: vi.fn(async (): Promise<never> => ({ kind: 'cancelled' }) as never),
    cancel: vi.fn()
  };
  const allowOrigin = vi.fn(async () => {});
  return {
    engine,
    allowOrigin,
    ...createRequestRunner({ engine, openEnvironment, allowOrigin, userAgent: 'Darang/1' })
  };
}

describe('createRequestRunner', () => {
  it('reports every problem and sends nothing', async () => {
    const { send, engine } = runner();
    const request = {
      method: 'GET it',
      url: '{{baseUrl}}/{{nowhere}}',
      params: [],
      headers: [{ id: 'h1', name: 'Host', value: 'x' }],
      body: { kind: 'file' as const, path: '/etc/passwd' }
    };
    expect(await send(sending('', { request }))).toEqual({
      kind: 'problems',
      problems: [
        { place: 'method', kind: 'invalid-method' },
        { place: 'url', kind: 'unknown-variable', name: 'nowhere' },
        { place: 'header', kind: 'reserved-header', name: 'Host', fieldId: 'h1' },
        { place: 'body', kind: 'unsupported-body' }
      ]
    });
    expect(engine.call).not.toHaveBeenCalled();
  });

  it('does not send what was cancelled while it was being filled in', async () => {
    const opened = Promise.withResolvers<HttpEnvironment>();
    const { send, cancel, engine } = runner(() => opened.promise);
    const outcome = send(sending('{{baseUrl}}'));
    cancel('a');
    opened.resolve(environment());
    expect(await outcome).toEqual({ kind: 'cancelled' });
    expect(engine.call).not.toHaveBeenCalled();
  });

  it('takes an answer once, and only to a question that was asked', async () => {
    const { send, answer, engine, allowOrigin } = runner();
    await expect(answer({ sendId: 'a', isAllowed: true })).rejects.toThrow('ended');
    const ask = { origin: 'https://other.example', secrets: ['key'] };
    engine.call.mockResolvedValueOnce({ kind: 'ask', ask } as never);
    await send(sending('https://other.example'));
    await answer({ sendId: 'a', isAllowed: false, remember: true });
    expect(allowOrigin).not.toHaveBeenCalled();
    await expect(answer({ sendId: 'a', isAllowed: true })).rejects.toThrow('ended');
  });

  it('previews a request without its secrets', async () => {
    const { preview, engine } = runner();
    const request = {
      method: 'POST',
      url: 'https://other.example/{{path}}?k={{key}}',
      params: [],
      headers: [{ id: 'h', name: 'Authorization', value: 'typed in' }],
      body: { kind: 'json' as const, text: '{"k":"{{key}}"}' }
    };
    const shown = await preview(sending('', { request }));
    expect(shown).toEqual({
      ok: true,
      method: 'POST',
      url: 'https://other.example/items?k=••••',
      headers: [
        { name: 'Authorization', value: '••••' },
        { name: 'Content-Type', value: 'application/json' }
      ],
      body: '{"k":"••••"}',
      secretsToApprove: ['key']
    });
    expect(engine.call).not.toHaveBeenCalled();
  });
});
