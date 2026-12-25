import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpCapture, HttpCheck } from '@ext/http/shared/collection.types';
import { createPatternMatcher } from './matchPattern';
import { closeServers, serve, startEngine } from './testing/engineHarness';

let engine: Awaited<ReturnType<typeof startEngine>>;
beforeEach(async () => {
  engine = await startEngine();
});
afterEach(async () => {
  closeServers();
  await engine.stop();
});

const TOKEN = 'eyJ-captured-token';
const token: HttpCapture = { kind: 'body', id: 'c', variable: 'token', path: '$.token' };
const tokenCheck: HttpCheck = {
  kind: 'body',
  id: 'k',
  path: '$.token',
  operator: 'equals',
  expected: 'other'
};

const logInServer = () =>
  serve((_, response) => {
    response.setHeader('X-Session', TOKEN);
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ token: TOKEN, status: 'ok' }));
  });

async function sent(...parameters: Parameters<typeof engine.send>) {
  const outcome = await engine.send(...parameters);
  if (outcome.kind !== 'reply') throw new Error(JSON.stringify(outcome));
  return outcome;
}

describe('checks and captured values in the engine', () => {
  it('masks a captured value in the very reply it came with', async () => {
    const url = await logInServer();
    const { reply, capturedValues } = await sent(
      // The request sent it too.
      { url: `${url}/?again=${TOKEN}` },
      { baseUrl: url },
      { captures: [token], checks: [tokenCheck] }
    );
    expect(capturedValues).toEqual([{ name: 'token', value: TOKEN }]);
    expect(JSON.stringify(reply)).not.toContain(TOKEN);
    expect(reply.captured).toEqual([{ id: 'c', variable: 'token' }]);
    expect(reply.checks).toMatchObject([{ isPassed: false, actual: '"••••"' }]);
    const { text } = await engine.call('read', { replyId: reply.replyId, start: 0, length: 1000 });
    expect(text).toBe('{"token":"••••","status":"ok"}');
  });

  it('leaves a short value readable, wherever it shows up', async () => {
    const url = await serve((_, response) => response.end('{"id":3,"total":9007199254740993}'));
    const { reply, capturedValues } = await sent(
      { url },
      { baseUrl: url },
      { captures: [{ kind: 'body', id: 'c', variable: 'id', path: '$.id' }] }
    );
    expect(capturedValues).toEqual([{ name: 'id', value: '3' }]);
    const { text } = await engine.call('read', { replyId: reply.replyId, start: 0, length: 1000 });
    expect(text).toBe('{"id":3,"total":9007199254740993}');
  });

  it('looks at the body before secrets are masked', async () => {
    const url = await logInServer();
    const { reply } = await sent(
      { url },
      { baseUrl: url, secrets: [{ id: 's', name: 'mine', value: TOKEN }] },
      { checks: [{ ...tokenCheck, expected: '{{mine}}' }] }
    );
    expect(reply.checks).toEqual([
      { id: 'k', subject: '$.token', demand: 'is ••••', isPassed: true, actual: '"••••"' }
    ]);
    expect(reply.captured).toBeUndefined();
  });

  it('says why a body was not looked at', async () => {
    const url = await logInServer();
    const { reply: cut } = await sent(
      { url },
      { baseUrl: url },
      { maxBodyBytes: 10, checks: [tokenCheck], captures: [token] }
    );
    expect(cut.checks?.[0].problem).toBe('The body did not come whole.');
    expect(cut.captured?.[0].problem).toBe('The body did not come whole.');
    const { reply: saved } = await sent(
      { url },
      { baseUrl: url },
      { downloadTo: `${engine.folder}/reply.json`, checks: [tokenCheck] }
    );
    expect(saved.checks?.[0].problem).toBe('The body went to a file.');
    const { reply: head } = await sent(
      { url, method: 'HEAD' },
      { baseUrl: url },
      { checks: [tokenCheck] }
    );
    expect(head.checks?.[0].problem).toBe('The reply has no body.');
  });
});

describe('createPatternMatcher', () => {
  it('tries a pattern', () => {
    const matches = createPatternMatcher();
    expect(matches('^a.c$', 'abc')).toEqual({ isMatch: true });
    expect(matches('^b', 'abc')).toEqual({ isMatch: false });
    expect(matches('(tok-1', 'abc')).toEqual({
      problem: 'The pattern is not a regular expression.'
    });
    expect(matches('a'.repeat(1001), 'abc')).toEqual({ problem: 'The pattern is too long.' });
  });

  it('stops patterns that would never end, all of them together', () => {
    const matches = createPatternMatcher();
    const startedAt = performance.now();
    for (let count = 0; count < 20; count++) {
      expect(matches('(a+)+$', `${'a'.repeat(60)}b`)).toEqual({
        problem: 'The pattern takes too long to try.'
      });
    }
    expect(performance.now() - startedAt).toBeLessThan(5000);
  });
});
