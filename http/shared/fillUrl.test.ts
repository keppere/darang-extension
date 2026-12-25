import { describe, expect, it } from 'vitest';
import type { HttpField } from './collection.types';
import { fillForm } from './fillForm';
import { fillUrl } from './fillUrl';
import { maskMarked } from './markedText';
import { createVariableScope } from './variables';

const fields = (values: Record<string, string>): HttpField[] =>
  Object.entries(values).map(([name, value]) => ({ id: name, name, value }));
const scope = (
  values: Record<string, string>,
  secrets: Record<string, string> = {},
  baseUrl = ''
) =>
  createVariableScope({
    environment: { baseUrl, variables: fields(values), secrets: fields(secrets) }
  });
function url(
  template: string,
  values: Record<string, string> = {},
  secrets: Record<string, string> = {},
  params: HttpField[] = []
): string {
  const filled = fillUrl(template, params, scope(values, secrets));
  if (!filled.ok) throw new Error(JSON.stringify(filled.problems));
  expect(new URL(filled.value.url.text).href).toBe(filled.value.url.text);
  expect(new URL(filled.value.url.text).origin).toBe(filled.value.origin);
  return maskMarked(filled.value.url);
}
function problem(
  template: string,
  values: Record<string, string> = {},
  secrets: Record<string, string> = {}
): string[] {
  const filled = fillUrl(template, [], scope(values, secrets));
  return filled.ok ? [] : filled.problems.map(found => found.kind);
}

describe('URLs', () => {
  it('encodes values into the path and the query, where they cannot end anything', () => {
    expect(url('https://a.test/u/{{id}}?q={{q}}', { id: 'a/b?c#d', q: "x&y=1 é'" })).toBe(
      'https://a.test/u/a%2Fb%3Fc%23d?q=x%26y%3D1%20%C3%A9%27'
    );
  });

  it('lets a variable open the URL, with a path and query of its own', () => {
    expect(url('{{base}}/users?x=1', { base: 'https://A.test:443/v1' })).toBe(
      'https://a.test/v1/users?x=1'
    );
    expect(url('{{base}}{{id}}', { base: 'https://a.test/?q=', id: 'a&b' })).toBe(
      'https://a.test/?q=a%26b'
    );
    expect(
      url('{{scheme}}://{{host}}:{{port}}', { scheme: 'http', host: 'b.test', port: '81' })
    ).toBe('http://b.test:81/');
  });

  it('writes the URL as a parser does, without its fragment', () => {
    expect(url(' https://a.test\\x y/ü?a=<b>|c#part{{v}} ', { v: '1' })).toBe(
      'https://a.test/x%20y/%C3%BC?a=%3Cb%3E|c'
    );
  });

  it('marks a secret in the path, the query, a parameter and a nested base URL', () => {
    const secrets = { token: 'a b&c' };
    expect(url('https://a.test/{{token}}/x?t={{token}}', {}, secrets)).toBe(
      'https://a.test/••••/x?t=••••'
    );
    expect(url('https://a.test/?a=1#f', {}, secrets, fields({ key: '{{token}}', b: '' }))).toBe(
      'https://a.test/?a=1&key=••••&b='
    );
    expect(url('{{base}}&z=1', { base: 'https://a.test/?t={{token}}' }, secrets)).toBe(
      'https://a.test/?t=••••&z=1'
    );
  });

  it('marks everything after the origin when parsing moves the text', () => {
    expect(url('https://a.test/x/../{{token}}/y', {}, { token: 's' })).toBe('https://a.test••••');
    expect(url('https://a.test/x/../y')).toBe('https://a.test/y');
  });

  it('leaves out parameters that are off or empty, and says which one is wrong', () => {
    const params = [
      { id: '1', name: 'a', value: 'b', enabled: false },
      { id: '2', name: '', value: '' }
    ];
    expect(url('https://a.test', {}, {}, params)).toBe('https://a.test/');
    expect(fillUrl('https://a.test', fields({ q: '{{nope}}' }), scope({}))).toEqual({
      ok: false,
      problems: [{ kind: 'unknown-variable', name: 'nope', fieldId: 'q' }]
    });
  });

  it('puts one separator before a parameter, also after a variable that is empty', () => {
    const page = fields({ page: '2' });
    expect(url('https://a.test/?{{filter}}', { filter: '' }, {}, page)).toBe(
      'https://a.test/?page=2'
    );
    expect(url('https://a.test/?a=1&{{filter}}', { filter: '' }, {}, page)).toBe(
      'https://a.test/?a=1&page=2'
    );
    expect(url('https://a.test/?a={{filter}}', { filter: '' }, {}, page)).toBe(
      'https://a.test/?a=&page=2'
    );
  });

  it('keeps a value from changing the host', () => {
    for (const host of ['evil.test/', 'evil.test?', 'evil.test#', 'x@evil.test', 'evil.test\\']) {
      expect(problem('https://{{sub}}.a.test/', { sub: host })).toEqual(['invalid-host-value']);
    }
    expect(problem('https://{{token}}.a.test/', {}, { token: 's' })).toEqual(['secret-in-host']);
    expect(problem('https://a.test@evil.test/')).toEqual(['credentials-in-url']);
  });

  it('refuses a value that climbs out of its folder', () => {
    expect(problem('https://a.test/files/{{name}}/x', { name: '..' })).toEqual(['dot-segment']);
    expect(problem('https://a.test/files/.{{dot}}', { dot: '.' })).toEqual(['dot-segment']);
    expect(url('https://a.test/files/{{name}}', { name: '..a' })).toBe('https://a.test/files/..a');
  });

  it('refuses what is not an http URL', () => {
    for (const template of [
      '',
      '/users',
      'a.test/x',
      'localhost:3000',
      'https:/a.test',
      'http://'
    ]) {
      expect(problem(template)).toEqual(['invalid-url']);
    }
    expect(problem('file:///etc/passwd')).toEqual(['unsupported-scheme']);
    expect(problem(`https://${'a'.repeat(5000)}/`)).toEqual(['invalid-url']);
    for (const end of [' ', '\0', '\x1f']) {
      expect(problem(`https://a.test${end}/a`)).toEqual(['invalid-url']);
      expect(problem('{{base}}/a', { base: `https://a.test${end}` })).toEqual(['invalid-url']);
    }
  });
});

describe('variables inside the one that opens a URL', () => {
  const inBase = (baseUrl: string, run: Record<string, string>, template = '{{baseUrl}}/users') =>
    fillUrl(
      template,
      [],
      createVariableScope({
        run: new Map(Object.entries(run)),
        environment: { baseUrl, variables: fields({ mid: '{{x}}', api: baseUrl }), secrets: [] }
      })
    );
  const TENANT = 'https://a.test/v1/{{x}}';

  it.each(['{{baseUrl}}/users', '{{api}}/users'])('are values in %s', template => {
    const text = (base: string, x: string) => {
      const filled = inBase(base, { x }, template);
      return filled.ok ? filled.value.url.text : filled.problems;
    };
    expect(text(TENANT, 'x?admin=1#')).toBe('https://a.test/v1/x%3Fadmin%3D1%23/users');
    expect(text(TENANT, '../admin')).toBe('https://a.test/v1/..%2Fadmin/users');
    expect(text(TENANT, '..')).toEqual([{ kind: 'dot-segment' }]);
    expect(text('https://a.test/v1/{{mid}}', 'a/b')).toBe('https://a.test/v1/a%2Fb/users');
    expect(text('https://a.test/?q={{x}}&u=', 'a&b')).toBe('https://a.test/?q=a%26b&u=/users');
    expect(text('http://{{x}}/v1', 'localhost:3000')).toBe('http://localhost:3000/v1/users');
    expect(text('https://{{x}}/v1', 'a.test/admin#')).toEqual([
      { kind: 'invalid-host-value', names: ['x'] }
    ]);
    expect(text('https://{{mid}}/v1', 'u@a.test')).toEqual([
      { kind: 'invalid-host-value', names: ['x'] }
    ]);
    expect(text('{{x}}/v1', 'https://a.test')).toEqual([
      { kind: 'invalid-host-value', names: ['x'] }
    ]);
  });
});

describe('forms', () => {
  it('encodes names and values, with the marks', () => {
    const filled = fillForm(
      [
        ...fields({ 'a b': '{{token}}', c: 'é~&' }),
        { id: 'x', name: 'x', value: 'x', enabled: false }
      ],
      scope({}, { token: 's t' })
    );
    if (!filled.ok) throw new Error('expected a form');
    expect(filled.value.text).toBe('a+b=s+t&c=%C3%A9%7E%26');
    expect(maskMarked(filled.value)).toBe('a+b=••••&c=%C3%A9%7E%26');
    expect(fillForm(fields({ a: '{{b}}' }), scope({}))).toMatchObject({
      ok: false,
      problems: [{ fieldId: 'a' }]
    });
  });
});
