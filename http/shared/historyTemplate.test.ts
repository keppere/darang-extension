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

  it('knows a credential of a header without what stands before it', () => {
    const headers = [
      field('Authorization', 'Bearer abc123'),
      field('Cookie', 'theme=dark; sid=c00kie')
    ];
    const sent = request({ headers });
    const { hidden } = historyTemplate(sent);
    expect(historyUrl('https://a.test/done/abc123/c00kie', sent, hidden)).toBe(
      'https://a.test/done/••••/••••'
    );
  });

  it('does not take a short cookie for a credential anywhere else', () => {
    const sent = request({ headers: [field('Cookie', 'lang=en; page=1')] });
    const { hidden } = historyTemplate(sent);
    expect(historyUrl('https://a.test/en/1', sent, hidden)).toBe('https://a.test/en/1');
  });

  it.each([
    ['https://a.test/in?next=https://b.test/x?token=s3cret&page=1', 'token=••••&page=1'],
    ['https://a.test/in?next=/x?q=1?token=s3?cret', '?q=1?token=••••'],
    ['https://a.test/in?token=a?b=s3cret', 'in?token=••••'],
    ['https://a.test/in?next=https%3A%2F%2Fb.test%3Ftoken%3Ds3cret&page=1', 'next=••••&page=1'],
    [
      'https://a.test/in?next=https%3A%2F%2Fb.test%3Fpage%3D2',
      'next=https%3A%2F%2Fb.test%3Fpage%3D2'
    ]
  ])('masks a credential of an address within the address %s', (url, shown) => {
    expect(historyTemplate(request({ url })).template.url).toContain(shown);
    expect(historyUrl(url, request({}), [])).toContain(shown);
    expect(historyUrl(url, request({}), [])).not.toContain('s3');
  });

  it('is done with a hostile address at once', () => {
    const started = performance.now();
    historyUrl('?a='.repeat(100_000), request({}), []);
    historyUrl('?a=%3F'.repeat(100_000), request({}), []);
    historyUrl('?key='.repeat(100_000), request({}), []);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it.each([
    'client_secret=p1&page=2',
    'page=2&user[password]=p1',
    'mutation { signIn(name: "a", password: "p1") { id } }',
    '<login><password>p1</password></login>',
    '<a:Token type="x">p1</a:Token>',
    '<token><![CDATA[p1]]></token>',
    '<login password="p1"/>',
    "{'password': 'p1'}",
    'page: 2\npassword: p1',
    'token={{t}}p1',
    'Note: password=p1',
    'See https://a.test/x?token=p1'
  ])('leaves out a text that is no JSON and holds a credential: %s', text => {
    for (const kind of ['text', 'json'] as const) {
      const { template, isBodyLeftOut } = historyTemplate(request({ body: { kind, text } }));
      expect(isBodyLeftOut).toBe(true);
      expect(template.body).toBeUndefined();
    }
  });

  it.each([
    'client_secret={{t}}&page=2',
    'signIn(password: "{{my pin}}", name: "a")',
    '<token>{{t}}</token>',
    '<token/><page>2</page>',
    'page=2&tokens are good',
    '{"id": {{id}}, "note": "password: none", "token": "{{t}}"}',
    '{"note": "password=x"}'
  ])('keeps a text without one: %s', text => {
    const body = { kind: 'text', text } as const;
    expect(historyTemplate(request({ body }))).toMatchObject({
      template: { body },
      isBodyLeftOut: false
    });
  });

  it('is done with a hostile body at once', () => {
    const started = performance.now();
    for (const text of ['a', 'password', '<a ', 'password=', '<token ', "password='", 'token= ']) {
      historyTemplate(request({ body: { kind: 'text', text: text.repeat(100_000) } }));
      historyTemplate(request({ body: { kind: 'text', text: text.repeat(5000) } }));
    }
    expect(performance.now() - started).toBeLessThan(3000);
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
