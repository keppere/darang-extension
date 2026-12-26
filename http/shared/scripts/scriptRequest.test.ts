import { describe, expect, it } from 'vitest';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { prepareRequest } from '@ext/http/shared/prepareRequest';
import { maskMarked } from '@ext/http/shared/markedText';
import { createSecretFinder } from '@ext/http/shared/secretFinder';
import { createVariableScope } from '@ext/http/shared/variables';
import { changedRequest, visibleRequest, visibleVariables } from './scriptRequest';

const SECRET = 'a/b&c';
const secretNames = new Set(['apiToken']);
const scope = createVariableScope({
  captured: new Map([['session', 'from a reply']]),
  environment: {
    baseUrl: 'https://api.test',
    variables: [{ id: '1', name: 'alias', value: 'x-{{apiToken}}' }],
    secrets: [{ id: 's', name: 'apiToken', value: SECRET }]
  },
  collection: { variables: [{ id: '2', name: 'page', value: '2' }] }
});
const field = (name: string, value: string) => ({ id: name, name, value });
const template = (more: Partial<HttpRequestTemplate> = {}): HttpRequestTemplate => ({
  method: 'POST',
  url: '{{baseUrl}}/items',
  params: [field('page', '{{page}}'), field('key', '{{apiToken}}')],
  headers: [
    field('Authorization', 'Bearer {{apiToken}}'),
    field('X-Session', '{{session}}'),
    { ...field('X-Off', '1'), enabled: false }
  ],
  body: { kind: 'json', text: '{"page":{{page}},"key":"{{alias}}"}' },
  ...more
});

describe('a request as a script sees it', () => {
  it('is filled in, with the name of each secret where the secret is', () => {
    const { request, secrets } = visibleRequest(template(), scope, secretNames);
    expect(request).toEqual({
      method: 'POST',
      url: 'https://api.test/items?page=2&key={{apiToken}}',
      headers: [
        { name: 'Authorization', value: 'Bearer {{apiToken}}' },
        { name: 'X-Session', value: 'from a reply' }
      ],
      body: { text: '{"page":2,"key":"x-{{apiToken}}"}' }
    });
    expect([...secrets]).toEqual(['apiToken']);
    expect(JSON.stringify(request)).not.toContain(SECRET);
  });

  it('keeps what cannot be filled in as it is written', () => {
    const { request } = visibleRequest(
      template({ url: '{{baseUrl}}/{{later}}', headers: [field('X-Sign', '{{later}}')] }),
      scope,
      secretNames
    );
    expect(request.url).toContain('{{later}}');
    expect(request.headers).toEqual([{ name: 'X-Sign', value: '{{later}}' }]);
  });

  it('gives variables by value, and only the names of those that hold a secret', () => {
    const seen = visibleVariables(['page', 'alias', 'session', 'apiToken'], scope, {
      names: secretNames,
      findSecrets: createSecretFinder([{ name: 'apiToken', value: SECRET }])
    });
    expect(seen).toEqual({
      variables: [
        { name: 'page', value: '2' },
        { name: 'session', value: 'from a reply' }
      ],
      secretNames: ['apiToken', 'alias']
    });
  });
});

describe('a request after a script', () => {
  const after = (code: string, changes: Parameters<typeof changedRequest>[3]) => {
    const request = template();
    const seen = visibleRequest(request, scope, secretNames);
    const changed = changedRequest({ request, scope }, code, seen, changes);
    const prepared = prepareRequest(changed.request, changed.scope);
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.problems));
    const { url, headers, body } = prepared.request;
    return {
      url: url.text,
      shownUrl: maskMarked(url),
      headers: headers.map(({ name, value }) => [name, value.text]),
      body: body?.map(piece => (piece.kind === 'text' ? piece.content.text : piece.kind))
    };
  };

  it('has the secrets filled in where the script left their names', () => {
    const { url, shownUrl } = after('', {
      url: 'https://api.test/items?page=3&key={{apiToken}}',
      headers: []
    });
    expect(url).toBe('https://api.test/items?page=3&key=a%2Fb%26c');
    expect(shownUrl).not.toContain('a%2Fb');
  });

  it('replaces headers by name, and adds and removes them', () => {
    const { headers } = after('', {
      headers: [
        { kind: 'set', name: 'x-session', value: 'new' },
        { kind: 'set', name: 'X-Sign', value: 'abc' },
        { kind: 'remove', name: 'authorization' }
      ]
    });
    expect(headers).toEqual(
      expect.arrayContaining([
        ['x-session', 'new'],
        ['X-Sign', 'abc']
      ])
    );
    expect(headers.map(([name]) => name.toLowerCase())).not.toContain('authorization');
    expect(headers.filter(([name]) => name.toLowerCase() === 'x-session')).toHaveLength(1);
  });

  it('fills in a secret the code names, and no name that came from elsewhere', () => {
    const named = after("request.body = '{{alias}}'", {
      headers: [],
      body: { kind: 'text', text: '{{alias}}' }
    });
    expect(named.body).toEqual([`x-${SECRET}`]);
    const request = template({ params: [], headers: [], body: undefined });
    const changed = changedRequest(
      { request, scope },
      'request.body = variables.get("session")',
      visibleRequest(request, scope, secretNames),
      { headers: [], body: { kind: 'text', text: 'a reply said {{apiToken}}' } }
    );
    const prepared = prepareRequest(changed.request, changed.scope);
    expect(prepared).toMatchObject({
      ok: true,
      request: { body: [{ content: { text: 'a reply said {{apiToken}}', secrets: [] } }] }
    });
  });

  it('does not fill in a secret that only the sign-in or a switched-off header names', () => {
    const request = template({
      params: [],
      headers: [{ ...field('X-Off', '{{apiToken}}'), enabled: false }],
      auth: { kind: 'bearer', token: '{{apiToken}}' },
      body: { kind: 'json', text: '{}' }
    });
    const seen = visibleRequest(request, scope, secretNames);
    const changes = { headers: [], body: { kind: 'text' as const, text: '"{{apiToken}}"' } };
    const changed = changedRequest({ request, scope }, '', seen, changes);
    expect(prepareRequest(changed.request, changed.scope)).toMatchObject({
      ok: true,
      request: { body: [{ content: { text: '"{{apiToken}}"', secrets: [] } }] }
    });
  });

  it('encodes a secret in a form the script added to', () => {
    const fields = [field('secret', '{{apiToken}}'), field('note', 'a b&c')];
    const request = template({ body: { kind: 'form', fields } });
    const seen = visibleRequest(request, scope, secretNames);
    const sent = (text: string) => {
      const changes = { headers: [], body: { kind: 'text' as const, text } };
      const changed = changedRequest({ request, scope }, '', seen, changes);
      const prepared = prepareRequest(changed.request, changed.scope);
      return prepared.ok && prepared.request.body?.[0];
    };
    const { body } = seen.request;
    const text = body && 'text' in body ? body.text : '';
    expect(sent(`${text}&grant=x`)).toMatchObject({
      content: { text: 'secret=a%2Fb%26c&note=a+b%26c&grant=x' }
    });
    // Something else than a form is sent as it is.
    expect(sent('{"a": 1}')).toMatchObject({ content: { text: '{"a": 1}' } });
  });

  it('sends no body when the script takes it out', () => {
    expect(after('', { headers: [], body: { kind: 'none' } }).body).toBeUndefined();
  });
});
