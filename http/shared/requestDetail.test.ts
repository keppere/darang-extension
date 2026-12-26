import { expect, it } from 'vitest';
import type { HttpBody, HttpRequestItem } from './collection.types';
import { MAX_DETAIL_CHARS, requestDetail } from './requestDetail';

const item = (parts: Partial<HttpRequestItem['request']>, rest = {}): HttpRequestItem => ({
  kind: 'request',
  id: 'r',
  name: 'R',
  request: { method: 'POST', url: '/', params: [], headers: [], ...parts },
  ...rest
});
const bodyOf = (body: HttpBody) => requestDetail(item({ body }))[0];

it('lists only the parts that hold something, and what is off as off', () => {
  expect(requestDetail(item({}))).toEqual([]);
  const params = [
    { id: 'a', name: 'page', value: '{{page}}' },
    { id: 'b', name: 'old', value: '1', enabled: false }
  ];
  expect(requestDetail(item({ params }))).toEqual([
    {
      label: 'Params',
      rows: [
        { id: 'a', name: 'page', value: '{{page}}', isOff: false },
        { id: 'b', name: 'old', value: '1', isOff: true }
      ]
    }
  ]);
});

it('shows no credential that was typed, and names the variables', () => {
  const parts = requestDetail(
    item(
      {
        headers: [
          { id: 'h', name: 'Authorization', value: 'Bearer typed' },
          { id: 'i', name: 'X-Api-Key', value: '{{apiKey}}' }
        ],
        body: { kind: 'form', fields: [{ id: 'f', name: 'password', value: 'typed' }] }
      },
      { environment: { values: [{ id: 'v', name: 'apiToken', value: 'typed' }] } }
    )
  );
  expect(parts.map(({ label }) => label)).toEqual(['Values', 'Headers', 'Body']);
  expect(JSON.stringify(parts)).not.toContain('typed');
  expect(JSON.stringify(parts)).toContain('{{apiKey}}');
});

it('cuts a long body and says so, and shows nothing when the cut goes through a credential', () => {
  const long = bodyOf({ kind: 'json', text: `{"a":"${'x'.repeat(100_000)}"}` });
  expect(long.text).toHaveLength(MAX_DETAIL_CHARS);
  expect(long.note).toMatch(/Only its beginning/);
  const start = `{"a":"${'x'.repeat(MAX_DETAIL_CHARS - 40)}","password":"`;
  const cut = bodyOf({ kind: 'json', text: `${start}${'s3cret'.repeat(400)}"}` });
  expect(cut.text).toBeUndefined();
  expect(cut.note).toMatch(/Not shown/);
});

it.each([
  ['text' as const, `ghp_${'a1B2'.repeat(9)}`],
  ['json' as const, `sk_live_${'a1B2'.repeat(9)}`]
])('shows nothing of a token that the cut of a %s body goes through', (kind, token) => {
  const text = `${'x'.repeat(MAX_DETAIL_CHARS - 8)} ${token} and more`;
  const shown = bodyOf({ kind, text });
  expect(shown.text).toHaveLength(MAX_DETAIL_CHARS);
  expect(shown.text).not.toContain(token.slice(0, 4));
});

it('names a file without its folder, and a check, a capture and a script without their content', () => {
  expect(bodyOf({ kind: 'file', path: '/home/someone/a.bin' }).text).toBe('File a.bin');
  const parts = requestDetail(
    item(
      {},
      {
        checks: [{ id: 'c', kind: 'status', operator: 'equals', expected: '200' }],
        captures: [{ id: 'p', kind: 'body', path: '$.id', variable: 'orderId' }],
        scripts: { before: { text: 'secretCode()' }, after: { text: ' ' } }
      }
    )
  );
  expect(parts.map(({ rows }) => rows?.map(({ name }) => name))).toEqual([
    ['Status'],
    ['Save $.id of the JSON body as {{orderId}}'],
    ['Before the request']
  ]);
});
