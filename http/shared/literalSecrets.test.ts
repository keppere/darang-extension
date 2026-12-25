import { describe, expect, it } from 'vitest';
import type { HttpBody } from './collection.types';
import { parseCollection } from './collectionDocument';
import { ungrantedFiles } from './fileGrants';
import { findLiteralSecrets } from './literalSecrets';

describe('credentials written into a collection', () => {
  it('finds them, and accepts references', () => {
    const request = (id: string, template: Record<string, unknown>) => ({
      kind: 'request',
      id,
      request: template
    });
    const parsed = parseCollection(
      JSON.stringify({
        type: 'http-collection',
        version: 1,
        auth: { kind: 'bearer', token: 'abc' },
        items: [
          { kind: 'folder', id: 'f', auth: { kind: 'basic', username: 'u', password: 'p' } },
          request('ok', {
            url: 'https://{{u}}:{{p}}@a.test/a:b@c',
            auth: { kind: 'api-key', placement: 'query', name: 'k', value: '{{key}}' },
            headers: [{ id: 'h', name: 'Authorization', value: 'Bearer {{t}}' }]
          }),
          request('bad', {
            url: 'https://u:p@a.test',
            auth: { kind: 'oauth2', grant: 'client-credentials', clientSecret: 'x' },
            headers: [{ id: 'h', name: 'X-Api-Key', value: 'x' }]
          })
        ]
      })
    );
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(findLiteralSecrets(parsed.collection)).toEqual([
      { field: 'token' },
      { itemId: 'f', field: 'password' },
      { itemId: 'bad', field: 'client-secret' },
      { itemId: 'bad', field: 'header', fieldId: 'h' },
      { itemId: 'bad', field: 'url' }
    ]);
  });
});

describe('a password in a URL', () => {
  const isFound = (url: string): boolean => {
    const items = [{ kind: 'request', id: 'r', request: { url } }];
    const parsed = parseCollection(JSON.stringify({ type: 'http-collection', version: 1, items }));
    if (!parsed.ok) throw new Error(parsed.reason);
    return findLiteralSecrets(parsed.collection).length > 0;
  };

  it('is everything between the first colon and the last @', () => {
    expect(isFound('https://user:literal:{{x}}@a.test')).toBe(true);
    expect(isFound('https://me@a.test:literal@a.test')).toBe(true);
    expect(isFound('https://user:{{x}}@a.test')).toBe(false);
    expect(isFound('https://a.test:80\\x@y')).toBe(false);
  });

  it('is looked for quickly', () => {
    const started = performance.now();
    isFound(`https://${':'.repeat(50_000)}`);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('files a request names', () => {
  it('need a grant for this request and exactly this path', () => {
    const body: HttpBody = {
      kind: 'multipart',
      parts: [
        { kind: 'file', id: '1', name: 'a', path: '/home/me/.ssh/id_ed25519' },
        { kind: 'file', id: '2', name: 'b', path: '/ok' },
        { kind: 'file', id: '3', name: 'c', path: '/off', enabled: false },
        { kind: 'text', id: '4', name: 'd', value: '/text' }
      ]
    };
    const grants = [
      { requestId: 'r', path: '/ok' },
      { requestId: 'other', path: '/home/me/.ssh/id_ed25519' }
    ];
    expect(ungrantedFiles('r', body, grants)).toEqual(['/home/me/.ssh/id_ed25519']);
    expect(ungrantedFiles('r', { kind: 'file', path: '' }, grants)).toEqual(['']);
    expect(ungrantedFiles('r', undefined, [])).toEqual([]);
  });
});
