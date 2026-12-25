import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpOAuth2 } from '../shared/collection.types';
import { parseEnvironment, type HttpEnvironment } from '../shared/environment';
import type { OAuthToken } from '../shared/oauth';
import type { HttpSignInOutcome, HttpSignInTarget } from '../shared/send.types';
import { closeServers, serve, startEngine } from './engine/testing/engineHarness';
import { CapturedValues } from './capturedValues';
import { createExchange, createOriginMemory } from './exchange';
import { createRequestRunner } from './requestRunner';
import { createSignIns } from './signIn';
import { createTokens } from './tokens';
import type { TokenStore } from './tokenStore';

type TokenAnswer = (fields: URLSearchParams, authorization: string | undefined) => object;

/** A provider that signs everybody in, and notes what it is asked. */
async function startProvider() {
  const asked: { fields: URLSearchParams; authorization: string | undefined }[] = [];
  const challenges = new Map<string, string>();
  const provider = {
    url: '',
    asked,
    answer: ((fields, authorization) => {
      const verifier = fields.get('code_verifier');
      if (fields.get('grant_type') === 'authorization_code') {
        const challenge = createHash('sha256')
          .update(verifier ?? '')
          .digest('base64url');
        if (challenges.get(fields.get('code') ?? '') !== challenge)
          return { error: 'bad verifier' };
      }
      const count = asked.length;
      return {
        access_token: `token-${count}`,
        token_type: 'Bearer',
        expires_in: 3600,
        ...(fields.get('grant_type') !== 'client_credentials' && {
          refresh_token: `again-${count}`
        }),
        seen: authorization
      };
    }) as TokenAnswer,
    /** What the browser does with the page: it signs in and goes back. */
    async visit(page: string): Promise<void> {
      const { searchParams } = new URL(page);
      const code = `code-${challenges.size}`;
      challenges.set(code, searchParams.get('code_challenge') ?? '');
      const back = new URL(searchParams.get('redirect_uri') ?? '');
      back.searchParams.set('code', code);
      back.searchParams.set('state', searchParams.get('state') ?? '');
      await fetch(back);
    }
  };
  provider.url = await serve((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const fields = new URLSearchParams(Buffer.concat(chunks).toString());
      const { authorization } = request.headers;
      asked.push({ fields, authorization });
      const reply = provider.answer(fields, authorization);
      response.writeHead('error' in reply ? 400 : 200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(reply));
    });
  });
  return provider;
}

function memoryStore(): TokenStore & { tokens: Map<string, OAuthToken> } {
  const tokens = new Map<string, OAuthToken>();
  const key = (...parts: string[]) => parts.join(' ');
  return {
    tokens,
    read: async (id, identity) => tokens.get(key(id, identity)),
    save: async (id, identity, token) => void tokens.set(key(id, identity), token),
    remove: async (id, identity) => void tokens.delete(key(id, identity))
  };
}

let engine: Awaited<ReturnType<typeof startEngine>>;
let provider: Awaited<ReturnType<typeof startProvider>>;
beforeEach(async () => {
  engine = await startEngine();
  provider = await startProvider();
});
afterEach(async () => {
  closeServers();
  await engine.stop();
});

/** Runs before a reply is discarded, while its file would still be there. */
const beforeDiscard = vi.fn();

function start({ allowsProvider = true } = {}) {
  const parsed = parseEnvironment({
    baseUrl: 'https://api.example.com',
    secrets: [{ id: 's1', name: 'clientSecret', value: 'hidden-value' }],
    allowedOrigins: allowsProvider ? [provider.url] : []
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  const environment: HttpEnvironment = parsed.environment;
  const client = {
    call: engine.call,
    cancel: (sendId: string) => void engine.handle({ type: 'cancel', sendId }),
    discard: (replyIds: string[]) => {
      beforeDiscard();
      void engine.handle({ type: 'discard', replyIds });
    }
  };
  const store = memoryStore();
  const allowOrigin = vi.fn(async () => {});
  const openPage = vi.fn((page: string) => provider.visit(page));
  const rememberOrigin = createOriginMemory(allowOrigin, { debug() {} });
  const openEnvironment = async () => environment;
  const captured = new CapturedValues(() => {});
  const sendThroughEngine = createExchange({
    engine: client,
    rememberOrigin,
    userAgent: 'Darang/test',
    captured
  });
  const signIns = createSignIns({
    tokens: createTokens({ engine: client, sendThroughEngine, store, captured }),
    captured,
    openEnvironment,
    problemsOf: () => [],
    rememberOrigin,
    openPage
  });
  const runner = createRequestRunner({
    onAsking() {},
    engine: client,
    liveSends: { open() {}, close() {} },
    sendThroughEngine,
    signIns,
    openEnvironment,
    history: { start: () => async () => {} },
    captured,
    runQuery: async () => expect.fail('no query was expected'),
    scripts: {
      clientOf: () => ({ run: async () => expect.fail('no script was expected') }),
      isAllowed: () => false
    },
    grantedFiles: { ofRequest: () => [], ofEnvironment: () => [] }
  });
  return { environment, store, allowOrigin, openPage, signIns, runner };
}

const target = (more: Partial<HttpOAuth2> = {}): HttpSignInTarget & { auth: HttpOAuth2 } => ({
  environmentId: 'e1',
  collectionVariables: [],
  auth: {
    kind: 'oauth2',
    grant: 'authorization-code',
    authorizationUrl: `${provider.url}/authorize`,
    tokenUrl: `${provider.url}/token`,
    clientId: 'app',
    clientSecret: '{{clientSecret}}',
    scope: 'read',
    ...more
  }
});
const byClient = (more: Partial<HttpOAuth2> = {}) =>
  target({ grant: 'client-credentials', authorizationUrl: '', ...more });

/** Sends a request to a server that answers with the `Authorization` it got. */
async function echo() {
  const url = await serve((request, response) => response.end(request.headers.authorization));
  const sending = (sendId: string, { auth }: Pick<HttpSignInTarget, 'auth'>) => ({
    sendId,
    environmentId: 'e1',
    collectionVariables: [],
    request: { method: 'GET', url, params: [], headers: [], auth }
  });
  const authorizationOf = async (outcome: { kind: string; reply?: { replyId: string } }) => {
    const { reply } = outcome;
    if (!reply) throw new Error(JSON.stringify(outcome));
    const bytes = await engine.call('read-raw', { replyId: reply.replyId });
    return new TextDecoder().decode(bytes);
  };
  return { url, sending, authorizationOf };
}

const message = (outcome: HttpSignInOutcome | { kind: 'ask' }) =>
  outcome.kind === 'failed' ? outcome.message : outcome.kind;

describe('signing in with the browser', () => {
  it('trades the code for a token, which the window never sees', async () => {
    const { signIns, store, openPage } = start();
    const outcome = await signIns.start({ signInId: 'a', ...target() });
    expect(outcome).toMatchObject({
      kind: 'signed-in',
      status: { isSignedIn: true, renewsItself: true, expiresAt: expect.any(Number) }
    });
    expect(JSON.stringify(outcome)).not.toMatch(/token-|again-/);
    const [{ fields, authorization }] = provider.asked;
    expect(fields.get('grant_type')).toBe('authorization_code');
    expect(fields.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(authorization).toBe(`Basic ${btoa('app:hidden-value')}`);
    expect([...store.tokens.values()]).toMatchObject([
      { accessToken: 'token-1', refreshToken: 'again-1' }
    ]);
    // It waited for this browser only.
    const back = new URL(openPage.mock.lastCall?.[0] ?? '').searchParams.get('redirect_uri') ?? '';
    await expect(fetch(back)).rejects.toThrow();
    expect(await signIns.status(target())).toMatchObject({ isSignedIn: true });
    expect(await signIns.status(target({ scope: 'write' }))).toMatchObject({ isSignedIn: false });
    await signIns.forget(target());
    expect(store.tokens.size).toBe(0);
  });

  it('opens web pages only, and comes back to this device only', async () => {
    const { signIns, openPage } = start();
    const problemOf = async (more: Partial<HttpOAuth2>) => {
      const outcome = await signIns.start({ signInId: 'a', ...target(more) });
      return outcome.kind === 'problems' ? outcome.problems[0].kind : outcome;
    };
    expect(await problemOf({ authorizationUrl: 'http://login.example/' })).toBe(
      'unsafe-sign-in-address'
    );
    expect(await problemOf({ redirectUrl: 'https://example.com/cb' })).toBe(
      'invalid-redirect-address'
    );
    expect(await problemOf({ authorizationUrl: 'file:///etc/passwd' })).toEqual(expect.any(String));
    expect(openPage).not.toHaveBeenCalled();
  });

  it('needs an environment to keep the token with', async () => {
    const { signIns, runner } = start();
    const withoutOne = { ...target(), environmentId: undefined };
    const problems = [{ kind: 'sign-in-needs-environment', place: 'sign-in' }];
    expect(await signIns.start({ signInId: 'a', ...withoutOne })).toEqual({
      kind: 'problems',
      problems
    });
    const { sending } = await echo();
    expect(
      await runner.send({ ...sending('b', withoutOne), environmentId: undefined })
    ).toMatchObject({ kind: 'problems', problems });
  });

  it('asks before the client secret goes to an address the environment does not allow', async () => {
    const { signIns, store, allowOrigin } = start({ allowsProvider: false });
    const signIn = () => signIns.start({ signInId: 'a', ...target() });
    const question = {
      kind: 'ask',
      ask: {
        origin: provider.url,
        secrets: ['clientSecret', 'sign-in code'],
        isSignIn: true,
        canRemember: true
      }
    };
    expect(await signIn()).toMatchObject(question);
    expect(message(await signIns.answer({ sendId: 'a', isAllowed: false }))).toContain('Stopped');
    expect(provider.asked).toEqual([]);

    expect(await signIn()).toMatchObject(question);
    const outcome = await signIns.answer({ sendId: 'a', isAllowed: true, shouldRemember: true });
    expect(outcome.kind).toBe('signed-in');
    expect(allowOrigin).toHaveBeenCalledWith('e1', provider.url);
    expect(store.tokens.size).toBe(1);
  });

  it('asks before a secret goes into the address of the page', async () => {
    const { signIns, openPage } = start({ allowsProvider: false });
    const withSecret = target({ clientId: '{{clientSecret}}' });
    expect(await signIns.start({ signInId: 'a', ...withSecret })).toMatchObject({
      kind: 'ask',
      ask: { origin: provider.url, secrets: ['clientSecret'] }
    });
    expect(openPage).not.toHaveBeenCalled();
    expect(message(await signIns.answer({ sendId: 'a', isAllowed: false }))).toContain('Stopped');
    expect(openPage).not.toHaveBeenCalled();
  });

  it('hides a secret the provider quotes when it comes back', async () => {
    const { signIns, openPage } = start();
    openPage.mockImplementation(async page => {
      const { searchParams } = new URL(page);
      const back = new URL(searchParams.get('redirect_uri') ?? '');
      back.searchParams.set('error', 'denied');
      back.searchParams.set('error_description', `no client ${searchParams.get('client_id')}`);
      back.searchParams.set('state', searchParams.get('state') ?? '');
      await fetch(back);
    });
    const withSecret = target({ clientId: '{{clientSecret}}' });
    expect(message(await signIns.start({ signInId: 'a', ...withSecret }))).toBe(
      'The provider refused the sign-in: no client ••••'
    );
  });

  it('asks once about an address it is told to remember', async () => {
    const { signIns, allowOrigin } = start({ allowsProvider: false });
    await signIns.start({ signInId: 'a', ...target({ clientId: '{{clientSecret}}' }) });
    const outcome = await signIns.answer({ sendId: 'a', isAllowed: true, shouldRemember: true });
    expect(outcome.kind).toBe('signed-in');
    expect(allowOrigin).toHaveBeenCalledOnce();
  });

  it('keeps no token on the disk outside its store', async () => {
    const { signIns } = start();
    const seen: string[] = [];
    provider.answer = () => ({ access_token: 'token', expires_in: 3600 });
    beforeDiscard.mockImplementationOnce(() => {
      seen.push(
        existsSync(engine.bodyFolder)
          ? `files: ${readdirSync(engine.bodyFolder).length}`
          : 'files: 0'
      );
    });
    expect((await signIns.start({ signInId: 'a', ...target() })).kind).toBe('signed-in');
    expect(seen).toEqual(['files: 0']);
  });

  it('can be cancelled while the page is open', async () => {
    const { signIns, openPage, store } = start();
    openPage.mockResolvedValue(undefined);
    const outcome = signIns.start({ signInId: 'a', ...target() });
    await vi.waitFor(() => expect(openPage).toHaveBeenCalled());
    signIns.cancel('a');
    expect(await outcome).toEqual({ kind: 'cancelled' });
    expect(store.tokens.size).toBe(0);
  });

  it('never repeats a secret the provider quotes', async () => {
    const { signIns } = start();
    provider.answer = fields => ({
      error: 'invalid_client',
      error_description: `hidden-value is wrong for ${fields.get('code')} ${fields.get('code_verifier')}`
    });
    const text = message(await signIns.start({ signInId: 'a', ...target() }));
    expect(text).toBe('The token server refused: •••• is wrong for •••• ••••');
  });
});

describe('a request that signs in with OAuth 2.0', () => {
  it('asks for one token for many requests, and uses it again', async () => {
    const { runner } = start();
    const { url, sending, authorizationOf } = await echo();
    const ids = ['a', 'b', 'c'];
    const questions = await Promise.all(ids.map(id => runner.send(sending(id, byClient()))));
    // The token is a secret like any other: it goes to a new address only after a yes.
    expect(questions).toMatchObject(
      ids.map(() => ({ kind: 'ask', ask: { origin: url, secrets: ['access token'] } }))
    );
    const outcomes = await Promise.all(
      ids.map(sendId => runner.answer({ sendId, isAllowed: true }))
    );
    expect(await Promise.all(outcomes.map(authorizationOf))).toEqual(
      ids.map(() => 'Bearer token-1')
    );
    expect(JSON.stringify(outcomes)).not.toContain('token-1');
    expect(provider.asked).toHaveLength(1);
  });

  it('says that the server refused the token, and that a client has none before it asks', async () => {
    const { runner, signIns } = start();
    const url = await serve((_request, response) => {
      response.statusCode = 401;
      response.end();
    });
    const client = byClient();
    expect(await signIns.status(client)).toMatchObject({ isSignedIn: false, renewsItself: true });
    const { sending } = await echo();
    const refused = sending('a', client);
    await runner.send({ ...refused, request: { ...refused.request, url } });
    const outcome = await runner.answer({ sendId: 'a', isAllowed: true });
    expect(outcome).toMatchObject({ reply: { status: 401, isSignInRefused: true } });
    expect(await signIns.status(client)).toMatchObject({ isSignedIn: true });
  });

  it('says that the user must sign in, and sends nothing', async () => {
    const { runner } = start();
    const { sending } = await echo();
    expect(await runner.send(sending('a', target()))).toEqual({
      kind: 'problems',
      problems: [{ kind: 'not-signed-in', place: 'sign-in' }]
    });
    expect(provider.asked).toEqual([]);
  });

  it('renews an old token, and keeps a refresh token the server did not replace', async () => {
    const { signIns, runner, store } = start();
    await signIns.start({ signInId: 's', ...target() });
    const [[key, token]] = store.tokens;
    store.tokens.set(key, { ...token, expiresAt: Date.now() - 1 });
    provider.answer = () => ({ access_token: 'fresh', expires_in: 60 });
    const { sending } = await echo();
    expect(await runner.send(sending('a', target()))).toMatchObject({ kind: 'ask' });
    expect(provider.asked[1].fields.get('refresh_token')).toBe('again-1');
    expect(store.tokens.get(key)).toMatchObject({ accessToken: 'fresh', refreshToken: 'again-1' });
    runner.cancel('a');
  });

  it('forgets a sign-in the provider ended, and keeps one it could not reach', async () => {
    const { signIns, runner, store } = start();
    const { sending } = await echo();
    await signIns.start({ signInId: 's', ...target() });
    const [[key, token]] = store.tokens;
    store.tokens.set(key, { ...token, expiresAt: 1 });
    provider.answer = () => ({ error: 'temporarily_unavailable' });
    expect(await runner.send(sending('a', target()))).toMatchObject({ kind: 'failed' });
    expect(store.tokens.has(key)).toBe(true);
    provider.answer = () => ({ error: 'invalid_grant' });
    expect(await runner.send(sending('b', target()))).toMatchObject({
      kind: 'problems',
      problems: [{ kind: 'not-signed-in' }]
    });
    expect(store.tokens.has(key)).toBe(false);
  });

  it('leaves the line when it is cancelled, and lets the next one through', async () => {
    const { runner } = start();
    const { sending } = await echo();
    const held = Promise.withResolvers<void>();
    const slow = await serve((_request, response) => {
      void held.promise.then(() => response.end('{"access_token":"late"}'));
    });
    const auth = byClient({ tokenUrl: slow, clientSecret: '' });
    const first = runner.send(sending('a', auth));
    const second = runner.send(sending('b', auth));
    const third = runner.send(sending('c', auth));
    runner.cancel('b');
    expect(await second).toEqual({ kind: 'cancelled' });
    runner.cancel('a');
    expect(await first).toEqual({ kind: 'cancelled' });
    held.resolve();
    expect(await third).toMatchObject({ kind: 'ask', ask: { secrets: ['access token'] } });
  });

  it('uses the environment’s sign-in when it has none, and its own header instead of either', async () => {
    const { runner, environment } = start();
    environment.auth = { kind: 'bearer', token: '{{clientSecret}}' };
    const { sending, authorizationOf } = await echo();
    expect(await runner.send(sending('a', { auth: undefined }))).toMatchObject({
      kind: 'ask',
      ask: { secrets: ['clientSecret'] }
    });
    const reply = await runner.answer({ sendId: 'a', isAllowed: true });
    expect(await authorizationOf(reply)).toBe('Bearer hidden-value');

    const own = sending('b', byClient());
    const headers = [{ id: 'h', name: 'authorization', value: 'mine' }];
    const sent = await runner.send({ ...own, request: { ...own.request, headers } });
    expect(await authorizationOf(sent)).toBe('mine');
    expect(provider.asked).toEqual([]);
  });

  it('is shown without its token', async () => {
    const { runner } = start();
    const { url, sending } = await echo();
    expect(await runner.preview(sending('a', byClient()))).toMatchObject({
      ok: true,
      url: `${url}/`,
      headers: [{ name: 'Authorization', value: '••••' }],
      secretsToApprove: ['access token']
    });
    expect(provider.asked).toEqual([]);
  });
});
