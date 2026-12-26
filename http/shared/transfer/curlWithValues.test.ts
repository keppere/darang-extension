import { describe, expect, it } from 'vitest';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { createVariableScope } from '@ext/http/shared/variables';
import { writeCurlWithValues } from './curlWithValues';
import { parseCurl } from './parseCurl';

const scope = createVariableScope({
  environment: {
    baseUrl: 'https://api.example.com/v1',
    variables: [{ id: 'v1', name: 'user', value: "o'hara" }],
    secrets: [{ id: 's1', name: 'token', value: "s'$(id) &1" }]
  }
});

const request = (parts: Partial<HttpRequestTemplate>): HttpRequestTemplate => ({
  method: 'POST',
  url: '{{baseUrl}}/users/{{user}}',
  params: [],
  headers: [],
  ...parts
});

function commandOf(parts: Partial<HttpRequestTemplate>) {
  const result = writeCurlWithValues(request(parts), scope, new Set(['https://api.example.com']));
  if (!result.ok) throw new Error(result.message);
  return result;
}

const field = (name: string, value: string) => ({ id: name, name, value });

describe('writeCurlWithValues', () => {
  it('fills in the address, sign-in, headers and body as a send would', () => {
    const { command, notes } = commandOf({
      params: [field('q', '{{token}}')],
      headers: [field('X-User', '{{user}}')],
      auth: { kind: 'bearer', token: '{{token}}' },
      body: { kind: 'json', text: '{"t":"{{token}}"}' }
    });
    expect(notes).toEqual([]);
    expect(command).not.toContain('{{');
    expect(command).toContain(
      `--url 'https://api.example.com/v1/users/o%27hara?q=s%27%24%28id%29%20%261'`
    );
    expect(command).toContain(`-H 'Authorization: Bearer s'\\''$(id) &1'`);
    expect(command).toContain(`-H 'Content-Type: application/json'`);
    expect(command).toContain(`--data-raw '{"t":"s'\\''$(id) &1"}'`);
  });

  it('says that it left out a part it does not know', () => {
    const { command, notes } = commandOf({
      body: {
        kind: 'multipart',
        parts: [
          { kind: 'text', id: 'p1', name: 'user', value: 'me' },
          { kind: 'unsupported', id: 'p2', original: { kind: 'later' } }
        ]
      }
    });
    expect(command).toContain(`--form-string 'user=me'`);
    expect(notes).toEqual([{ kind: 'unsupported-parts-omitted', count: 1 }]);
  });

  it('keeps the parts of a form apart, without a boundary or a path', () => {
    const { command } = commandOf({
      headers: [field('Content-Type', 'multipart/form-data; boundary=x')],
      body: {
        kind: 'multipart',
        parts: [
          { kind: 'text', id: 'p1', name: 'user', value: '{{user}}' },
          { kind: 'file', id: 'p2', name: 'avatar', path: '/home/me/secret.png' }
        ]
      }
    });
    expect(command).toContain(`--form-string 'user=o'\\''hara'`);
    expect(command).toContain(`-F 'avatar=@'`);
    expect(command).not.toMatch(/boundary|secret\.png/);
  });

  it('writes a form so that it reads back the same', () => {
    const { command } = commandOf({ body: { kind: 'form', fields: [field('a b', '{{token}}')] } });
    const read = parseCurl(command);
    expect(read).toMatchObject({ ok: true, request: { method: 'POST', body: { kind: 'form' } } });
  });

  it('says that an OAuth 2.0 sign-in is left out', () => {
    const { notes, command } = commandOf({
      auth: {
        kind: 'oauth2',
        grant: 'client-credentials',
        authorizationUrl: '',
        tokenUrl: 'https://a.example',
        clientId: 'me',
        clientSecret: '{{token}}',
        scope: ''
      }
    });
    expect(notes).toEqual([{ kind: 'oauth2-omitted' }]);
    expect(command).not.toContain('Authorization');
  });

  it('warns when it takes secrets to an address the environment does not list', () => {
    const auth = { kind: 'bearer', token: '{{token}}' } as const;
    expect(commandOf({ url: 'https://other.test/x', auth }).notes).toEqual([
      { kind: 'secrets-to-other-origin', origin: 'https://other.test', names: ['token'] }
    ]);
    expect(commandOf({ url: 'https://other.test/x' }).notes).toEqual([]);
  });

  it('says what has no value, and never what a secret is', () => {
    expect(writeCurlWithValues(request({ url: '{{baseUrl}}/{{missing}}' }), scope)).toEqual({
      ok: false,
      message: '{{missing}} has no value.'
    });
    const parts = [{ kind: 'text' as const, id: 'p', name: 'a', value: '{{gone}}' }];
    const result = writeCurlWithValues(request({ body: { kind: 'multipart', parts } }), scope);
    expect(result).toEqual({ ok: false, message: '{{gone}} has no value.' });
  });
});
