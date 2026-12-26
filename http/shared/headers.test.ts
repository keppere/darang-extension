import { describe, expect, it } from 'vitest';
import {
  bearerCredentials,
  checkHeader,
  fillHeaders,
  cookieValueAt,
  holdsLiteralCredential,
  maskHeader
} from './headers';
import { plainText, secretText } from './markedText';
import { createVariableScope } from './variables';

const row = (name: string, value: string) => ({ id: name, name, value });
const fill = (headers: ReturnType<typeof row>[], values: Record<string, string> = {}) =>
  fillHeaders(
    headers,
    createVariableScope({
      run: new Map(Object.entries(values)),
      environment: { baseUrl: '', variables: [], secrets: [row('token', 's3cret')] }
    })
  );

describe('headers', () => {
  it('fills in the ones that are on, with the marks', () => {
    const filled = fill([
      row('X-A', 'v {{token}}'),
      { ...row('X-Off', '{{nope}}'), enabled: false } as ReturnType<typeof row>,
      row('', '')
    ]);
    if (!filled.ok) throw new Error('expected headers');
    expect(filled.value.map(maskHeader)).toEqual([{ name: 'X-A', value: 'v ••••' }]);
  });

  it('refuses a value that would start another header', () => {
    for (const value of ['a\r\nX-Admin: 1', 'a\nb', 'a\0b', 'snow☃']) {
      expect(fill([row('X-A', '{{v}}')], { v: value })).toEqual({
        ok: false,
        problems: [{ kind: 'invalid-header-value', fieldId: 'X-A' }]
      });
    }
    expect(fill([row('X-{{v}}', '1')], { v: 'a: b' })).toMatchObject({
      problems: [{ kind: 'invalid-header-name' }]
    });
    expect(
      checkHeader({ name: 'Authorization', value: bearerCredentials(plainText('a\nb')) }).ok
    ).toBe(false);
  });

  it('refuses headers that belong to the engine, and a secret as a name', () => {
    for (const name of ['Host', 'content-length', 'Transfer-Encoding', 'Proxy-Authorization']) {
      expect(fill([row(name, 'x')])).toMatchObject({
        problems: [{ kind: 'reserved-header', name }]
      });
    }
    expect(fill([row('X-{{token}}', '1')])).toMatchObject({
      problems: [{ kind: 'secret-in-name' }]
    });
  });

  it('names every secret in a header name', () => {
    const secrets = [row('a', '1'), row('b', '2')];
    const scope = createVariableScope({ environment: { baseUrl: '', variables: [], secrets } });
    expect(fillHeaders([row('X-{{a}}-{{b}}', '1')], scope)).toMatchObject({
      problems: [{ kind: 'secret-in-name', names: ['a', 'b'] }]
    });
  });

  it('hides a credential header whole, also one that was typed in', () => {
    expect(maskHeader({ name: 'cookie', value: plainText('a=b') }).value).toBe('••••');
    const bearer = { name: 'X-Forwarded', value: bearerCredentials(secretText('t', 'token')) };
    expect(maskHeader(bearer).value).toBe('Bearer ••••');
  });

  it.each([
    ['Authorization', 'Bearer {{t}}', false],
    ['Authorization', '{{t}}', false],
    ['Authorization', 'Bearer abc', true],
    ['Authorization', 'abc{{t}}', true],
    ['Authorization', 'Bearer abc {{t}}', true],
    ['Authorization', 'sk-live-1 {{t}}', true],
    ['Authorization', 'AWS4-HMAC-SHA256 {{t}}', false],
    ['Authorization', 'Bearer {{t}}abc', true],
    ['X-Api-Key', 'abc', true],
    ['X-Api-Key', '', false],
    ['X-Api-Key', 'sk_live_abc123 {{region}}', true],
    ['X-Api-Key', '{{t}}', false],
    ['X-Auth-Token', 'Bearer {{t}}', false],
    ['X-Auth-Token', 'Bearer ', true],
    ['X-Auth-Token', 'Bearer abc {{t}}', true],
    ['X-Auth-Token', 'horse {{t}}', true],
    ['Proxy-Authorization', 'Basic {{t}}', false],
    ['Cookie', 'sid={{t}}; b={{u}}', false],
    ['Cookie', 'sid={{t}}; b=1', true],
    ['Accept', 'abc', false],
    ['X-Acme-Token', 'abc', true],
    ['X_Client_Secret', 'abc', true],
    ['X-Tokens-Left', '3', false],
    ['Idempotency-Key', 'abc', false]
  ])('says whether %s: %s holds a credential', (name, value, expected) => {
    expect(holdsLiteralCredential({ name, value })).toBe(expected);
  });
});

describe('the value of the cookie the cursor is in', () => {
  it.each([
    ['session=|', 'session=[]'],
    ['theme=dark; session=|', 'theme=dark; session=[]'],
    ['theme=dark; session=a|bc; lang=en', 'theme=dark; session=[abc]; lang=en'],
    ['theme=dark; ses|sion=abc; lang=en', 'theme=dark; session=[abc]; lang=en'],
    ['|theme=dark; b=1', 'theme=[dark]; b=1'],
    ['theme=dark|; b=1', 'theme=[dark]; b=1'],
    ['a=1; ab|c; b=2', 'a=1; [abc]; b=2'],
    ['a=1; |', 'a=1; []'],
    ['a=YWJj==|', 'a=[YWJj==]']
  ])('%s', (marked, expected) => {
    const cursor = marked.indexOf('|');
    const value = marked.replace('|', '');
    const { start, end } = cookieValueAt(value, cursor);
    expect(`${value.slice(0, start)}[${value.slice(start, end)}]${value.slice(end)}`).toBe(
      expected
    );
  });
});
