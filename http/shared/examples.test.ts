import { describe, expect, it } from 'vitest';
import { emptyCollection } from './collectionDocument';
import { addRequest, duplicateItem, findRequest } from './collectionEdits';
import {
  addExamples,
  makeExample,
  MAX_EXAMPLE_BODY,
  MAX_EXAMPLE_SOURCE,
  type ExampleSource
} from './examples';
import { readCollectionJson } from './transfer/readCollectionJson';
import { writeCollectionJson } from './transfer/writeCollectionJson';

const source = (more: Partial<ExampleSource> = {}): ExampleSource => ({
  id: 'e',
  name: '200 OK',
  status: 200,
  statusText: 'OK',
  headers: [],
  ...more
});
const JWT = 'eyJhbGciOiJI.eyJzdWIiOiIxMjM0.c2lnbmF0dXJl';

describe('makeExample', () => {
  it('drops cookies and credentials from the headers', () => {
    const { example } = makeExample(
      source({
        headers: [
          { name: 'Content-Type', value: 'application/json' },
          { name: 'Set-Cookie', value: 'sid=1' },
          { name: 'X-Auth-Token', value: 'abc' },
          { name: 'Location', value: 'https://a.test/cb?access_token=abc&state=ok' },
          { name: 'X-Debug', value: JWT }
        ]
      })
    );
    expect(example.headers.map(({ name, value }) => [name, value])).toEqual([
      ['Content-Type', 'application/json'],
      ['Location', 'https://a.test/cb?access_token=••••&state=ok'],
      ['X-Debug', '••••']
    ]);
  });

  it('masks credentials in its name, its status and the names of its headers', () => {
    const { example } = makeExample(
      source({
        name: `Reply to ${JWT}`,
        statusText: 'No hunter2-abc here',
        headers: [{ name: 'X-hunter2-abc', value: 'a hunter2-abc' }],
        hidden: ['hunter2-abc']
      })
    );
    expect(example).toMatchObject({
      name: 'Reply to ••••',
      statusText: 'No •••• here',
      headers: [{ name: 'X-••••', value: 'a ••••' }]
    });
  });

  it('masks the credentials a body names, wherever it repeats them', () => {
    const body = `{"access_token":"tok-secret-1","link":"/x?t=tok-secret-1","jwt":["${JWT}"],"id":7}`;
    const { example, loss } = makeExample(source({ body: body.replace('"jwt"', '"list"') }));
    expect(loss).toBeUndefined();
    expect(example.body).toBe('{"access_token":"••••","link":"/x?t=••••","list":["••••"],"id":7}');
    expect(
      makeExample(source({ body: '{"echo":"typed-pw"}', hidden: ['typed-pw'] })).example.body
    ).toBe('{"echo":"••••"}');
  });

  it('leaves a body out when it cannot be masked for certain, or is too large to search', () => {
    expect(makeExample(source({ body: '{"tokens":[],"token":["a-secret"]}' }))).toEqual({
      example: expect.not.objectContaining({ body: expect.anything() }),
      loss: 'credential'
    });
    expect(makeExample(source({ body: 'x'.repeat(MAX_EXAMPLE_SOURCE + 1) })).loss).toBe(
      'too-large'
    );
  });

  it('cuts a long body after masking it, and says so', () => {
    const body = `${'x'.repeat(MAX_EXAMPLE_BODY - 1)}😀 rest`;
    const { example, loss } = makeExample(source({ body }));
    expect(loss).toBe('cut');
    expect(example).toMatchObject({ isCut: true, body: 'x'.repeat(MAX_EXAMPLE_BODY - 1) });
  });
});

describe('addExamples', () => {
  const start = addRequest(emptyCollection(), { id: 'r', name: 'R' });
  const large = (id: string) => ({
    ...makeExample(source({ id })).example,
    body: 'x'.repeat(60_000)
  });

  it('says which limit is reached', () => {
    const full = addExamples(
      start,
      'r',
      Array.from({ length: 8 }, (_, index) => large(`e${index}`))
    );
    expect(findRequest(full, 'r')?.examples).toHaveLength(8);
    expect(() => addExamples(full, 'r', [large('one-more')])).toThrow('512 KB together');
    const many = Array.from({ length: 51 }, (_, index) => ({ ...large(`${index}`), body: '' }));
    expect(() => addExamples(start, 'r', many)).toThrow('50 examples at most');
  });

  it('copies them with their request', () => {
    const one = addExamples(start, 'r', [large('e')]);
    const { collection } = duplicateItem(one, 'r', () => 'copy');
    expect(findRequest(collection, 'copy')?.examples).toEqual(findRequest(one, 'r')?.examples);
  });
});

describe('examples in collection JSON', () => {
  const file = (response: unknown[]) =>
    JSON.stringify({
      info: { name: 'F', schema: 'v2.1' },
      item: [
        {
          name: 'R',
          request: {
            method: 'GET',
            url: 'https://a.test',
            auth: { type: 'bearer', bearer: [{ key: 'token', value: 'file-secret-1' }] }
          },
          response
        }
      ]
    });
  const read = (text: string) => {
    const result = readCollectionJson(text);
    if (!result.ok) throw new Error(result.message);
    const [item] = result.collection.items;
    if (item.kind !== 'request') throw new Error('no request');
    return { ...result, item };
  };

  it('come and go without the secrets of the file', () => {
    const response = {
      name: 'Found',
      status: 'OK',
      code: 200,
      header: [
        { key: 'Content-Type', value: 'application/json' },
        { key: 'Set-Cookie', value: 'a=b' }
      ],
      cookie: [{ name: 'a' }],
      body: '{"you_sent":"file-secret-1","n":1}'
    };
    const first = read(file([response]));
    expect(first.item.examples).toMatchObject([
      {
        name: 'Found',
        status: 200,
        statusText: 'OK',
        headers: [{ name: 'Content-Type', value: 'application/json' }],
        body: '{"you_sent":"••••","n":1}'
      }
    ]);
    expect(first.notes.map(({ kind }) => kind)).toEqual(['secrets-moved']);

    const again = read(writeCollectionJson(first.collection).json);
    expect(again.item.examples).toEqual(first.item.examples);
  });

  it('says what did not fit', () => {
    const body = 'x'.repeat(MAX_EXAMPLE_BODY + 1);
    const { item, notes } = read(file([...Array(20).fill({ code: 200, body }), null, 'junk']));
    expect(item.examples).toHaveLength(7);
    expect(item.examples?.[0].name).toBe('Example');
    expect(notes).toEqual(
      expect.arrayContaining([
        { kind: 'examples-left-out', count: 15 },
        { kind: 'example-bodies-cut', count: 7 }
      ])
    );
  });

  it('says that checks, captured values and scripts stay behind', () => {
    const collection = addRequest(emptyCollection(), { id: 'r', name: 'R' });
    findRequest(collection, 'r')!.checks = [{ kind: 'time', id: 't', expected: '1' }];
    expect(writeCollectionJson(collection).notes).toEqual([{ kind: 'checks-omitted', count: 1 }]);
    const scripted = addRequest(emptyCollection(), { id: 'r', name: 'R' });
    expect(writeCollectionJson(scripted).notes).toEqual([]);
    findRequest(scripted, 'r')!.scripts = { after: { text: 'check()' } };
    expect(writeCollectionJson(scripted).notes).toEqual([{ kind: 'checks-omitted', count: 1 }]);
  });
});
