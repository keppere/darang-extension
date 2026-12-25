import { describe, expect, it } from 'vitest';
import type { HttpRequestTemplate } from './collection.types';
import { historyTemplate, historyUrl, holdsTypedCredential } from './historyTemplate';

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

  it.each([
    ['https://a.test/cb#access_token=s3cret&x=1', 'https://a.test/cb#access_token=••••&x=1'],
    ['https://a.test/cb?a=1#id_token=s3cret', 'https://a.test/cb?a=1#id_token=••••'],
    ['https://me:s3cret@b.test/', 'https://me:••••@b.test/'],
    ['https://sk_live_s3cret51Abcdef12345678:@b.test/', 'https://••••:@b.test/'],
    ['https://sk%5Flive_s3cret51Abcdef12345678@b.test/', 'https://••••@b.test/'],
    ['https://ann@b.test/#top', 'https://ann@b.test/#top']
  ])('masks what a fragment or a user name holds: %s', (url, shown) => {
    expect(historyTemplate(request({ url })).template.url).toBe(shown);
    expect(historyUrl(url, request({}), [])).toBe(shown);
  });

  it('takes an address too deep in others for a credential, and never runs out of stack', () => {
    let url = 'https://a.test/?page=1';
    for (let i = 0; i < 6; i++) url = `https://a.test/?next=${encodeURIComponent(url)}`;
    expect(historyUrl(url, request({}), [])).toContain('••••');
    const nested = `https://a.test/?next=%${'25'.repeat(50_000)}3D1`;
    expect(() => historyUrl(nested, request({}), [])).not.toThrow();
  });

  it('masks a token that stands for the user name', () => {
    const auth = { kind: 'basic', username: 'sk_live_51Abcdef1234567890', password: '' } as const;
    expect(historyTemplate(request({ auth })).template.auth).toEqual({ ...auth, username: '••••' });
  });

  it.each([
    '{"pass\\u0077ord": "p1"}',
    '{"password":                         "p1"}',
    '{"secret": ["p1"], "id": {{id}}}',
    '{"count": {{n}}, "items": [{"secret": ["p1"]}]}',
    '{"{{name}}": {{a}}{{b}}, "secret": ["{{x}}p1"]}'
  ])('leaves out a JSON text with a credential that it cannot mask: %s', text => {
    const sent = historyTemplate(request({ body: { kind: 'json', text } }));
    expect(sent).toMatchObject({ isBodyLeftOut: true, hidden: ['p1'] });
  });

  it.each([
    '{"authorization": "Bearer {{t}}", "count": {{n}}}',
    '{"headers": [{"authorization": "Basic {{t}}"}], "token": ["{{t}}"]}'
  ])('leaves a JSON text alone whose credentials are references: %s', text => {
    const body = { kind: 'json', text } as const;
    const sent = historyTemplate(request({ body }));
    expect(sent).toMatchObject({ template: { body }, isBodyLeftOut: false, hidden: [] });
    expect(holdsTypedCredential(body)).toBe(false);
  });

  it('knows the credentials of a body that is too long to keep', () => {
    const text = `password=p1&page=${'x'.repeat(70_000)}`;
    expect(historyTemplate(request({ body: { kind: 'text', text } })).hidden).toEqual(['p1']);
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

describe('holdsTypedCredential', () => {
  it.each<[boolean, HttpRequestTemplate['body']]>([
    [true, { kind: 'json', text: '{"password": "p1"}' }],
    [true, { kind: 'text', text: 'password=p1' }],
    [true, { kind: 'form', fields: [field('password', 'p1')] }],
    [false, { kind: 'form', fields: [field('password', '{{pw}}')] }],
    [false, { kind: 'json', text: '{"password": "{{pw}}", "name": "Ann"}' }],
    [false, undefined]
  ])('%s: %o', (expected, body) => {
    expect(holdsTypedCredential(body)).toBe(expected);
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
