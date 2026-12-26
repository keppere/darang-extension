import { describe, expect, it } from 'vitest';
import { DEFAULT_NETWORK } from './environment';
import { networkFormOf } from './networkForm';
import { changedSecrets, environmentProblems, isLocalOnlyEnvironment } from './environmentRules';

const variable = (name: string, value = 'x', enabled?: boolean) => ({
  id: `v-${name}-${value}`,
  name,
  value,
  enabled
});
const secret = (name: string, value = 'hidden') => ({ id: `s-${name}`, name, value });
const problems = (change: Partial<Parameters<typeof environmentProblems>[0]>) =>
  environmentProblems({
    baseUrl: '',
    variables: [],
    secrets: [],
    allowedOrigins: [],
    network: networkFormOf(DEFAULT_NETWORK),
    ...change
  });

describe('environmentProblems', () => {
  it('accepts an environment with everything set, and an empty one', () => {
    expect(problems({})).toEqual([]);
    expect(
      problems({
        baseUrl: 'https://{{region}}.example.com/{{key}}',
        variables: [variable('region', 'eu')],
        secrets: [secret('key')],
        allowedOrigins: ['https://auth.example.com/login']
      })
    ).toEqual([]);
  });

  it.each([
    ['a mistyped scheme', 'https:/example.com'],
    ['another scheme', 'ftp://example.com'],
    ['a password', 'https://ada:pw@example.com'],
    ['an unknown variable', 'https://{{nowhere}}.example.com'],
    ['a query', 'https://example.com/v1?a=1'],
    ['a fragment', 'https://example.com/#top'],
    ['itself', 'https://example.com/{{baseUrl}}'],
    ['the whole address in a variable', '{{root}}']
  ])('refuses a base URL with %s', (_what, baseUrl) => {
    const variables = [variable('root', 'https://example.com')];
    expect(problems({ baseUrl, variables })).toMatchObject([{ field: 'baseUrl' }]);
  });

  it.each(['localhost:3000', 'api.example.com/v1'])('accepts %s, without a scheme', baseUrl =>
    expect(problems({ baseUrl })).toEqual([])
  );

  it('takes a variable with a question mark, which is sent encoded', () => {
    const variables = [variable('prefix', 'v1?a=1')];
    expect(problems({ baseUrl: 'https://example.com/{{prefix}}', variables })).toEqual([]);
  });

  it('refuses a secret in the host, which the network can see', () => {
    const [problem] = problems({
      baseUrl: 'https://{{key}}.example.com',
      secrets: [secret('key')]
    });
    expect(problem).toMatchObject({
      field: 'baseUrl',
      message: expect.stringContaining('{{key}}')
    });
  });

  it.each(['', 'a}b', '$uuid', 'baseUrl', 'x'.repeat(201)])('refuses the name %j', name => {
    expect(problems({ variables: [variable(name)] })).toMatchObject([{ field: 'variables' }]);
    expect(problems({ secrets: [secret(name)] })).toMatchObject([{ field: 'secrets' }]);
  });

  it('explains a secret or variable called baseUrl where it is, not at the base URL', () => {
    const baseUrl = 'https://example.com';
    expect(problems({ baseUrl, secrets: [secret('baseUrl')] })).toMatchObject([
      { field: 'secrets', message: expect.stringContaining('always means') as string }
    ]);
    expect(problems({ baseUrl, variables: [variable('baseUrl')] })).toMatchObject([
      { field: 'variables' }
    ]);
  });

  it('refuses a name that would stand for two values, but not one that is off', () => {
    const twice = [variable('host', 'a'), variable('host', 'b')];
    expect(problems({ variables: twice })).toMatchObject([{ entryId: 'v-host-b' }]);
    expect(problems({ variables: [twice[0], { ...twice[1], enabled: false }] })).toEqual([]);
    expect(problems({ variables: [variable('key')], secrets: [secret('key')] })).toMatchObject([
      { field: 'variables' }
    ]);
    expect(problems({ secrets: [secret('key'), { ...secret('key'), id: 'other' }] })).toMatchObject(
      [{ entryId: 'other' }]
    );
  });

  it('refuses an allowed address that is not one', () => {
    expect(problems({ allowedOrigins: ['https://a.example.com', 'b.example.com'] })).toMatchObject([
      { field: 'allowedOrigins', message: expect.stringContaining('b.example.com') }
    ]);
  });
});

describe('the route of an environment', () => {
  const kubeTunnel = {
    clusterId: 'c1',
    namespace: '',
    kind: 'service' as const,
    name: 'web',
    port: 80
  };
  const network = { ...networkFormOf(DEFAULT_NETWORK), route: { kubeTunnel } };

  it('is complete before it is saved, and leads to a base URL when it ends in a cluster', () => {
    expect(problems({ network }).map(({ field }) => field)).toEqual(['baseUrl', 'routeNamespace']);
    const route = { kubeTunnel: { ...kubeTunnel, namespace: 'shop' } };
    expect(problems({ baseUrl: 'http://web', network: { ...network, route } })).toEqual([]);
  });
});

describe('changedSecrets', () => {
  const stored = [secret('token', 'one'), secret('key', 'two')];

  it('keeps the value of a renamed secret and replaces one that has a new value', () => {
    const result = changedSecrets(stored, {
      secrets: [
        { id: 's-token', name: ' apiToken ' },
        { id: 's-key', name: 'key', value: 'three' }
      ],
      removedSecretIds: []
    });
    expect(result).toEqual({
      ok: true,
      secrets: [
        { id: 's-token', name: 'apiToken', value: 'one' },
        { id: 's-key', name: 'key', value: 'three' }
      ]
    });
  });

  it('removes only what it is told to, so a secret from another device stays', () => {
    const result = changedSecrets(stored, { secrets: [], removedSecretIds: ['s-token'] });
    expect(result).toEqual({ ok: true, secrets: [stored[1]] });
  });

  it('keeps a secret removed that is also changed, and takes an id once', () => {
    const removed = { secrets: [{ id: 's-token', name: 'token' }], removedSecretIds: ['s-token'] };
    expect(changedSecrets(stored, removed)).toEqual({ ok: true, secrets: [stored[1]] });
    const twice = [1, 2].map(number => ({ id: 's-key', name: `key${number}` }));
    expect(changedSecrets(stored, { secrets: twice, removedSecretIds: [] })).toEqual({
      ok: true,
      secrets: [stored[0], { id: 's-key', name: 'key2', value: 'two' }]
    });
  });

  it('refuses a new secret without a value', () => {
    const change = { secrets: [{ id: 'new', name: 'pin' }], removedSecretIds: [] };
    expect(changedSecrets(stored, change)).toEqual({ ok: false, withoutValue: 'pin' });
  });
});

describe('isLocalOnlyEnvironment', () => {
  const isLocal = (baseUrl: string, value = '') =>
    isLocalOnlyEnvironment({
      baseUrl,
      variables: [variable('host', value)],
      secrets: [],
      network: DEFAULT_NETWORK
    });

  it.each([
    'http://localhost:3000',
    'localhost:3000',
    'http://127.0.0.2/api',
    'http://[::1]:8080',
    'http://a.localhost'
  ])('keeps %s on this device', baseUrl => expect(isLocal(baseUrl)).toBe(true));

  it('looks at the address the variables make', () => {
    expect(isLocal('http://{{host}}:3000', 'localhost')).toBe(true);
    expect(isLocal('http://{{host}}:3000', 'api.example.com')).toBe(false);
  });

  it('is not misled by the value of a secret in the path', () => {
    const environment = {
      baseUrl: 'http://localhost:3000/{{token}}',
      variables: [],
      secrets: [secret('token', '..')],
      network: DEFAULT_NETWORK
    };
    expect(isLocalOnlyEnvironment(environment)).toBe(true);
  });

  it('syncs one with a route: the address is the far end’s own', () => {
    const network = { ...DEFAULT_NETWORK, route: { sshTunnel: { hostId: 'h1' } } };
    const environment = { baseUrl: 'http://localhost:3000', variables: [], secrets: [], network };
    expect(isLocalOnlyEnvironment(environment)).toBe(false);
  });

  it('syncs an environment without a base URL', () => {
    expect(isLocal('')).toBe(false);
  });
});
