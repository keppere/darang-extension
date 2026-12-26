import { describe, expect, it } from 'vitest';
import { basicCredentials } from './headers';
import { joinMarked, maskMarked, plainText, secretText } from './markedText';
import { decideRedirect, type HopRequest, type RedirectInput } from './redirects';
import { createSecretFinder } from './secretFinder';

const TOKEN = 's3cret/Value';
const token = secretText(TOKEN, 'token');

function decide(
  input: Partial<Omit<RedirectInput, 'request'>> & { request?: Partial<HopRequest> }
) {
  return decideRedirect({
    status: 302,
    location: '/next',
    redirectCount: 0,
    trust: { allowedOrigins: new Set(['https://api.test']) },
    allowsInsecureRedirect: false,
    findSecrets: createSecretFinder([{ name: 'token', value: TOKEN }]),
    ...input,
    request: {
      method: 'GET',
      url: plainText('https://api.test/start'),
      headers: [],
      usesClientCertificate: true,
      ...input.request
    }
  });
}
function follow(input: Parameters<typeof decide>[0]) {
  const decision = decide(input);
  if (decision.kind !== 'follow') throw new Error(JSON.stringify(decision));
  return decision;
}
const EVIL = 'https://evil.test/x';

describe('what follows a redirect', () => {
  it.each([
    [301, 'POST', 'GET', false],
    [302, 'POST', 'GET', false],
    [302, 'PUT', 'PUT', true],
    [303, 'PUT', 'GET', false],
    [303, 'GET', 'GET', false],
    [303, 'HEAD', 'HEAD', false],
    [302, 'GET', 'GET', true],
    [307, 'POST', 'POST', true],
    [308, 'DELETE', 'DELETE', true]
  ])('%i after %s sends %s', (status, method, expected, keepsBody) => {
    const { request } = follow({
      status,
      request: {
        method,
        body: { secrets: [], hasFiles: false },
        headers: [{ name: 'Content-Type', value: plainText('a/b') }]
      }
    });
    expect(request.method).toBe(expected);
    expect(request.body !== undefined).toBe(keepsBody);
    expect(request.headers).toHaveLength(keepsBody ? 1 : 0);
  });

  it('is the reply itself without a redirect status or an address', () => {
    expect(decide({ status: 200 })).toEqual({ kind: 'final' });
    expect(decide({ status: 304 })).toEqual({ kind: 'final' });
    expect(decide({ location: undefined })).toEqual({ kind: 'final' });
  });

  it('resolves the address, reads its bytes as UTF-8 and drops the fragment', () => {
    const location = Buffer.from('../é?a=1#x').toString('latin1');
    expect(follow({ location }).request.url.text).toBe('https://api.test/%C3%A9?a=1');
  });
});

describe('a new origin', () => {
  it('is not followed by a send that stays at its server, whatever the environment names', () => {
    const staysAtOrigin = true;
    expect(decide({ location: EVIL, staysAtOrigin })).toEqual({
      kind: 'stop',
      reason: 'other-origin'
    });
    const trust = { allowedOrigins: new Set(['https://evil.test']) };
    expect(decide({ location: EVIL, staysAtOrigin, trust }).kind).toBe('stop');
    expect(follow({ staysAtOrigin }).isNewOrigin).toBe(false);
  });

  const headers = [
    { name: 'authorization', value: plainText('typed in') },
    { name: 'Cookie', value: plainText('a=b') },
    { name: 'X-Custom', value: joinMarked([plainText('v='), token]) },
    { name: 'X-Basic', value: basicCredentials(plainText('u'), token) },
    { name: 'Accept', value: plainText('*/*') }
  ];

  it('asks for what may be hidden in it, for a new server only', () => {
    const request = { headers: [{ name: 'X-Sign', value: plainText('abc') }], mayHold: ['token'] };
    expect(decide({ location: EVIL, request })).toMatchObject({ kind: 'ask', secrets: ['token'] });
    expect(follow({ request }).request.mayHold).toEqual(['token']);
  });

  it('loses credentials, the client certificate and every header that holds a secret', () => {
    const decision = follow({ location: EVIL, request: { headers } });
    expect(decision.request.headers.map(header => header.name)).toEqual(['Accept']);
    expect(decision.droppedHeaders).toEqual(['authorization', 'Cookie', 'X-Custom', 'X-Basic']);
    expect(decision.request.usesClientCertificate).toBe(false);
    expect(decision.isNewOrigin).toBe(true);
  });

  it('does not get them back when the chain returns', () => {
    const away = follow({ location: EVIL, request: { headers } }).request;
    const back = follow({ location: 'https://api.test/', request: away }).request;
    expect(back.headers.map(header => header.name)).toEqual(['Accept']);
    expect(back.usesClientCertificate).toBe(false);
  });

  it('keeps everything on the same origin, but not on another port', () => {
    const same = follow({ request: { headers } });
    expect(same.request.headers).toHaveLength(headers.length);
    expect(same.request.usesClientCertificate).toBe(true);
    expect(follow({ location: 'https://api.test:8443/', request: { headers } }).isNewOrigin).toBe(
      true
    );
  });

  it.each([
    ['raw', `${EVIL}?t=${TOKEN}`],
    ['encoded', `${EVIL}?t=${encodeURIComponent(TOKEN)}`],
    [
      'in an address within it',
      `${EVIL}?next=${encodeURIComponent(`https://a.test/?k=${encodeURIComponent(TOKEN)}`)}`
    ],
    ['in Base64', `${EVIL}?t=${Buffer.from(`user:${TOKEN}`).toString('base64')}`],
    ['in the host', `https://${TOKEN.replace('/', '')}.evil.test/${TOKEN}`]
  ])('asks when the address repeats a secret %s', (_form, location) => {
    expect(decide({ location })).toMatchObject({ kind: 'ask', secrets: ['token'] });
  });

  it('sees a secret that parsing changed', () => {
    const findSecrets = createSecretFinder([{ name: 'key', value: 'AbCdEf' }]);
    for (const location of ['https://AbCdEf.evil.test/x', 'https://AbC\tdEf.evil.test/x']) {
      expect(decide({ location, findSecrets })).toMatchObject({ kind: 'ask', secrets: ['key'] });
    }
  });

  it.each([
    ['https://AbCdEf.evil.test/x', 'https://••••'],
    ['https://AbCdEf.evil.test/x?k=AbCdEf', 'https://••••'],
    ['https://%41bCdEf.evil.test/x', 'https://••••'],
    ['http:AbCdEf.evil.test/x', 'http://••••'],
    ['https://AbC\tdEf.evil.test/x', 'https://••••'],
    ['https://evil.test/AbCdEf/../x', 'https://evil.test••••'],
    ['https://evil.test/x#AbCdEf', 'https://evil.test/x']
  ])('hides a secret in the host of %s', (location, shown) => {
    const { hostname, origin } = new URL(location);
    const trust = { allowedOrigins: new Set([origin]) };
    const findSecrets = createSecretFinder([{ name: 'key', value: 'AbCdEf' }]);
    const { url } = follow({ location, findSecrets, trust, allowsInsecureRedirect: true }).request;
    expect(new URL(url.text).hostname).toBe(hostname);
    expect(maskMarked(url)).toBe(shown);
  });

  it('hides a secret that runs from the host into the path, or has letters beyond ASCII', () => {
    const shown = (location: string, value: string) => {
      const trust = { allowedOrigins: new Set([new URL(location).origin]) };
      const findSecrets = createSecretFinder([{ name: 'key', value }]);
      const bytes = Buffer.from(location).toString('latin1');
      return maskMarked(follow({ location: bytes, findSecrets, trust }).request.url);
    };
    expect(shown('https://Evil.test/Key', 'Evil.test/Key')).toBe('https://••••');
    expect(shown('https://schlüssel.test/x', 'schlüssel')).toBe('https://••••');
  });

  it('does not ask about a secret in a fragment, which is not sent', () => {
    expect(decide({ location: `${EVIL}#${TOKEN}` }).kind).toBe('follow');
  });

  it('asks before it repeats a body with a secret or a file, and follows once approved', () => {
    const request = { method: 'POST', body: { secrets: ['token'], hasFiles: true } };
    const input = { status: 307, location: EVIL, request };
    expect(decide(input)).toEqual({
      kind: 'ask',
      origin: 'https://evil.test',
      url: plainText(EVIL),
      secrets: ['token'],
      sendsFiles: true
    });
    const approval = { origin: 'https://evil.test', secrets: ['token'] };
    const trust = { allowedOrigins: new Set<string>(), approvals: [approval] };
    expect(decide({ ...input, trust })).toMatchObject({
      kind: 'ask',
      secrets: [],
      sendsFiles: true
    });
    trust.approvals = [{ ...approval, includesFiles: true } as typeof approval];
    expect(decide({ ...input, trust }).kind).toBe('follow');
    // The body does not travel after a 302.
    expect(decide({ ...input, status: 302 }).kind).toBe('follow');
  });

  it('needs no question for an origin the environment allows', () => {
    const decision = follow({
      location: `https://files.test/?t=${encodeURIComponent(TOKEN)}`,
      trust: { allowedOrigins: new Set(['https://files.test']) },
      request: { headers }
    });
    expect(maskMarked(decision.request.url)).toBe('https://files.test/?t=••••');
    expect(decision.request.headers.map(header => header.name)).toEqual(['Accept']);
  });
});

describe('where a redirect stops', () => {
  it.each([
    ['http://api.test/', 'https-to-http'],
    ['file:///etc/passwd', 'unsupported-scheme'],
    ['https://api.test@evil.test/', 'credentials-in-url'],
    ['https://', 'invalid-location']
  ])('stops at %s', (location, reason) => {
    expect(decide({ location })).toEqual({ kind: 'stop', reason });
  });

  it('goes to http only when the environment allows it, as a new origin', () => {
    const decision = follow({ location: 'http://api.test/', allowsInsecureRedirect: true });
    expect(decision.isNewOrigin).toBe(true);
  });

  it('follows ten redirects', () => {
    expect(decide({ redirectCount: 9 }).kind).toBe('follow');
    expect(decide({ redirectCount: 10 })).toEqual({ kind: 'stop', reason: 'too-many-redirects' });
  });
});
