import { describe, expect, it } from 'vitest';
import type { HttpRequestTemplate } from './collection.types';
import { historyTemplate, historyUrl } from './historyTemplate';

const request = (fields: Partial<HttpRequestTemplate>): HttpRequestTemplate => ({
  method: 'GET',
  url: 'https://a.test',
  params: [],
  headers: [],
  ...fields
});
const field = (name: string, value: string) => ({ id: name, name, value });

describe('historyTemplate', () => {
  it('masks credentials typed into every part, and keeps references', () => {
    const { template, hidden } = historyTemplate(
      request({
        url: 'https://me:p1@a.test/x?api_key=p2&page=2&token={{t}}',
        params: [field('access_token', 'p3'), field('q', 'shoes')],
        headers: [
          field('X-Api-Key', 'p4'),
          field('Authorization', 'Bearer {{t}}'),
          field('Accept', 'text/html')
        ],
        auth: { kind: 'basic', username: 'me', password: 'p5{{t}}' },
        body: { kind: 'json', text: '{"password": "p6", "name": "Ann", "secret": "{{t}}"}' }
      })
    );
    expect(template).toEqual(
      request({
        url: 'https://me:••••@a.test/x?api_key=••••&page=2&token={{t}}',
        params: [field('access_token', '••••'), field('q', 'shoes')],
        headers: [
          field('X-Api-Key', '••••'),
          field('Authorization', 'Bearer {{t}}'),
          field('Accept', 'text/html')
        ],
        auth: { kind: 'basic', username: 'me', password: '••••{{t}}' },
        body: { kind: 'json', text: '{"password": "••••", "name": "Ann", "secret": "{{t}}"}' }
      })
    );
    expect([...hidden].sort()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
  });

  it('gives a request without credentials back as it is', () => {
    const plain = request({ params: [field('q', '1')], body: { kind: 'file', path: '/a' } });
    expect(historyTemplate(plain)).toEqual({ template: plain, isBodyLeftOut: false, hidden: [] });
  });
});

describe('historyUrl', () => {
  it('masks the key of a sign-in under any name, and typed credentials anywhere', () => {
    const auth = { kind: 'api-key', placement: 'query', name: 'k9', value: '{{plain}}' } as const;
    expect(
      historyUrl('https://a.test/p2/x?k9=value&q=1&pass=word', request({ auth }), ['p2'])
    ).toBe('https://a.test/••••/x?k9=••••&q=1&pass=••••');
  });
});
