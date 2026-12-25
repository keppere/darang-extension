import { describe, expect, it } from 'vitest';
import type { HttpOAuth2 } from './collection.types';
import { maskHeader } from './headers';
import { plainText, secretNamesIn, secretText } from './markedText';
import { authorizationUrl, fillOAuth, isExpired, parseTokenReply, tokenRequest } from './oauth';
import { createVariableScope } from './variables';

const scope = createVariableScope({
  environment: {
    baseUrl: '',
    variables: [
      { id: 'v', name: 'tenant', value: 'acme' },
      { id: 'n', name: 'nothing', value: ' ' }
    ],
    secrets: [{ id: 's', name: 'pin', value: 'p+n&%' }]
  },
  collection: { variables: [] }
});

const auth = (more: Partial<HttpOAuth2> = {}): HttpOAuth2 => ({
  kind: 'oauth2',
  grant: 'authorization-code',
  authorizationUrl: 'https://login.example/{{tenant}}/authorize?audience=api',
  tokenUrl: 'https://login.example/token',
  clientId: 'app:1',
  clientSecret: '{{pin}}',
  scope: 'read write',
  ...more
});
const filled = (more: Partial<HttpOAuth2> = {}) => {
  const result = fillOAuth(auth(more), scope);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.value;
};

describe('an OAuth 2.0 sign-in', () => {
  it('says all that is missing, and needs a sign-in address only for the browser', () => {
    const empty = { authorizationUrl: ' ', tokenUrl: '', clientId: '' };
    const missing = (more: Partial<HttpOAuth2>) => {
      const result = fillOAuth(auth(more), scope);
      return result.ok
        ? []
        : result.problems.map(problem => 'missing' in problem && problem.missing);
    };
    expect(missing(empty)).toEqual(['sign-in-address', 'token-address', 'client-id']);
    expect(missing({ clientId: '{{nothing}}' })).toEqual(['client-id']);
    expect(missing({ ...empty, grant: 'client-credentials' })).toEqual([
      'token-address',
      'client-id'
    ]);
  });

  it('shares a token only between sign-ins that ask for the same', () => {
    expect(filled().identity).toBe(filled({ clientSecret: 'other' }).identity);
    for (const more of [
      { scope: 'read' },
      { clientId: 'app:2' },
      { tokenUrl: 'https://evil.example/token' },
      { authorizationUrl: 'https://evil.example' }
    ]) {
      expect(filled(more).identity).not.toBe(filled().identity);
    }
  });

  it.each([
    ['redirect_uri', 'redirect_uri=https%3A%2F%2Fevil.example'],
    ['response_type', 'audience=api&Response_Type=token'],
    ['state', 'state=known'],
    ['request_uri', 'request_uri=https%3A%2F%2Fevil.example']
  ])('refuses an address that brings its own %s', (name, query) => {
    const page = authorizationUrl(
      auth({ authorizationUrl: `https://login.example/authorize?${query}` }),
      scope,
      { state: 'st', codeChallenge: 'ch', redirectUrl: 'http://127.0.0.1:5000/callback' }
    );
    expect(page).toEqual({ ok: false, problems: [{ kind: 'sign-in-field-in-address', name }] });
  });

  it('opens a page that knows what to come back with', () => {
    const page = authorizationUrl(auth(), scope, {
      state: 'st',
      codeChallenge: 'ch',
      redirectUrl: 'http://127.0.0.1:5000/callback'
    });
    if (!page.ok) throw new Error('it is complete');
    const url = new URL(page.value.url.text);
    expect(url.origin + url.pathname).toBe('https://login.example/acme/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      audience: 'api',
      response_type: 'code',
      client_id: 'app:1',
      redirect_uri: 'http://127.0.0.1:5000/callback',
      scope: 'read write',
      state: 'st',
      code_challenge: 'ch',
      code_challenge_method: 'S256'
    });
  });

  it('names the client in a header, encoded first, or in the body', () => {
    const fields = [['code', secretText('c&d', 'sign-in code')]] as const;
    const bodyOf = ({ body }: ReturnType<typeof tokenRequest>) =>
      body?.map(piece => (piece.kind === 'text' ? piece.content.text : '')).join('');
    const withHeader = tokenRequest(filled(), fields);
    const header = withHeader.headers.find(({ name }) => name === 'Authorization');
    expect(atob(header?.value.text.replace('Basic ', '') ?? '')).toBe('app%3A1:p%2Bn%26%25');
    expect(header && maskHeader(header).value).not.toContain(header?.value.text.slice(6));
    expect(bodyOf(withHeader)).toBe('code=c%26d');
    const inBody = tokenRequest(filled({ clientAuthentication: 'body' }), fields);
    expect(inBody.headers.some(({ name }) => name === 'Authorization')).toBe(false);
    expect(bodyOf(inBody)).toBe('code=c%26d&client_id=app%3A1&client_secret=p%2Bn%26%25');
    const [piece] = inBody.body ?? [];
    expect(piece.kind === 'text' && secretNamesIn(piece.content)).toEqual(['sign-in code', 'pin']);
    // A public client has no secret, and says who it is in the body.
    const isPublic = tokenRequest(filled({ clientSecret: '' }), [['a', plainText('b')]]);
    expect(bodyOf(isPublic)).toBe('a=b&client_id=app%3A1');
  });
});

describe('a token reply', () => {
  const read = (reply: unknown, status = 200) =>
    parseTokenReply(status, typeof reply === 'string' ? reply : JSON.stringify(reply), 1000);

  it('is read with its end and its refresh token', () => {
    expect(
      read({ access_token: 'a', token_type: 'bearer', expires_in: '60', refresh_token: 'r' })
    ).toEqual({ ok: true, token: { accessToken: 'a', expiresAt: 61_000, refreshToken: 'r' } });
    expect(read({ access_token: 'a' })).toEqual({
      ok: true,
      token: { accessToken: 'a', expiresAt: undefined, refreshToken: undefined }
    });
  });

  it.each([
    ['a page', '<html>', 200, 'without a token'],
    ['nothing', {}, 200, 'without a token'],
    ['a token with an error status', { access_token: 'a' }, 500, 'answered 500'],
    ['an error with status 200', { error: 'invalid_grant' }, 200, 'invalid_grant'],
    ['a space for a token', { access_token: ' ' }, 200, 'no header can hold'],
    ['an empty description', { error: 'denied', error_description: ' ' }, 200, 'refused: denied'],
    ['a line break in the token', { access_token: 'a\r\nX: 1' }, 200, 'no header can hold'],
    ['another type', { access_token: 'a', token_type: 'mac' }, 200, 'cannot use']
  ])('is refused for %s', (_what, reply, status, message) => {
    expect(read(reply, status)).toMatchObject({
      ok: false,
      message: expect.stringContaining(message)
    });
  });

  it.each([[1e308], [true], [-5], ['soon'], [null]])(
    'has no end when the server says %s',
    expiresIn => {
      expect(
        read({ access_token: 'a', expires_in: expiresIn, refresh_token: '', error: '' })
      ).toEqual({
        ok: true,
        token: { accessToken: 'a', expiresAt: undefined, refreshToken: undefined }
      });
    }
  );

  it('is over shortly before its end, and never without one', () => {
    const token = { accessToken: 'a', expiresAt: 100_000 };
    expect(isExpired(token, 69_999)).toBe(false);
    expect(isExpired(token, 70_000)).toBe(true);
    expect(isExpired({ accessToken: 'a' }, Number.MAX_SAFE_INTEGER)).toBe(false);
  });
});
