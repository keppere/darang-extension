import { expect, it } from 'vitest';
import type { HttpCollection, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { holdsKnownToken, placesOfSecrets } from './exportedSecrets';

const TOKEN = 'ghp_123456789012345678901234567890123456';

const withRequest = (request: Partial<HttpRequestTemplate>): HttpCollection => ({
  ...emptyCollection(),
  items: [
    {
      kind: 'request',
      id: 'r',
      name: 'List',
      request: { method: 'GET', url: 'https://a.test', params: [], headers: [], ...request }
    }
  ]
});
const field = (name: string, value: string) => ({ id: name, name, value });

it.each<Partial<HttpRequestTemplate>>([
  { headers: [field('X-Note', TOKEN)] },
  { headers: [field('X-Debug', 'sk_live_TESTFAKEKEY1234567890abcdef')] },
  { body: { kind: 'json', text: `{"hello":"${TOKEN}"}` } },
  { body: { kind: 'form', fields: [field('password', 'hunter2')] } },
  { url: 'https://a.test/?access_token=abc' },
  { auth: { kind: 'bearer', token: 'abc' } }
])('names a request with a credential in it, whatever its field is called: %o', request => {
  expect(placesOfSecrets(withRequest(request))).toEqual(['List']);
});

it('names variables, and the sign-in of the collection', () => {
  const variables = [
    field('greeting', 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123'),
    field('apiToken', 'abc'),
    field('otherToken', '{{secret}}'),
    field('limit', '5')
  ];
  const auth = { kind: 'bearer', token: 'abc' } as const;
  expect(placesOfSecrets({ ...emptyCollection(), auth, variables })).toEqual([
    'The sign-in of the collection',
    'The variable "greeting"',
    'The variable "apiToken"'
  ]);
});

it('says nothing about ids, references and plain text', () => {
  const quiet = withRequest({
    url: 'https://a.test/users/123e4567-e89b-12d3-a456-426614174000',
    headers: [field('Authorization', 'Bearer {{token}}'), field('X-Task', 'ask-1234567890123')],
    body: { kind: 'json', text: '{"id":"5f2b1c9e8d7a6b5c4d3e2f1a","password":"{{pw}}"}' }
  });
  expect(placesOfSecrets(quiet)).toEqual([]);
});

it('is done with a long hostile text at once', () => {
  const started = performance.now();
  for (const run of ['eyJ-', 'eyJ_eyJ.', 'sk-', 'ghp_-']) holdsKnownToken(run.repeat(100_000));
  expect(performance.now() - started).toBeLessThan(1000);
});
