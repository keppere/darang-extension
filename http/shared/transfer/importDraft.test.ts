import { describe, expect, it } from 'vitest';
import { parseCollection } from '@ext/http/shared/collectionDocument';
import { contentOf, previewOf, reservedNamesOf } from './importDraft';
import { readImport, type ImportDraft } from './importFormats';

function draftOf(input: unknown): ImportDraft {
  const read = readImport(typeof input === 'string' ? input : JSON.stringify(input));
  if (!read.ok) throw new Error(read.message);
  return read.draft;
}

const collectionJson = (parts: object) => ({ info: { name: 'Shop' }, item: [], ...parts });

function collectionOf(draft: ImportDraft, names: [string, string][] = []) {
  let nextId = 0;
  const content = contentOf(draft, new Map(names), () => `new-${nextId++}`);
  if (content.kind !== 'collection') throw new Error('not a collection');
  const parsed = parseCollection(content.content);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.collection;
}

describe('readImport', () => {
  it.each([
    ['collection', collectionJson({})],
    ['collection', { info: { schema: 'https://example.com/v2.1.0/collection.json' } }],
    ['environment', { values: [] }],
    ['collection', { openapi: '3.1.0', info: { title: 'Shop' }, paths: {} }],
    ['collection', 'openapi: 3.0.3\ninfo:\n  title: Shop\npaths: {}\n'],
    ['request', "curl 'https://api.example.com/users'"],
    ['request', '  curl.exe https://api.example.com']
  ])('knows a %s by its shape', (kind, input) => {
    expect(draftOf(input).kind).toBe(kind);
  });

  it('takes a byte order mark', () => {
    expect(draftOf(`\uFEFF${JSON.stringify(collectionJson({}))}`).name).toBe('Shop');
  });

  it.each([
    ['', 'nothing in it'],
    ['{"info": ', 'not valid JSON'],
    ['[1, 2]', 'does not know this format'],
    ['curlew', 'does not know this format'],
    ['x'.repeat(21 * 1024 * 1024), '20 MB']
  ])('says what is wrong with a text it cannot read (%#)', (text, message) => {
    expect(readImport(text)).toEqual({ ok: false, message: expect.stringContaining(message) });
  });

  it('names a request after its method and path', () => {
    const nameOf = (command: string) => draftOf(command).name;
    expect(nameOf("curl -X DELETE 'https://api.example.com/users/1?force=1'")).toBe(
      'DELETE /users/1'
    );
    expect(nameOf('curl https://api.example.com/')).toBe('GET api.example.com');
  });
});

describe('previewOf', () => {
  it('counts what comes in and shows no secret value', () => {
    const draft = draftOf(
      collectionJson({
        variable: [{ key: 'host', value: 'a.example' }],
        item: [
          {
            name: 'Users',
            item: [
              {
                name: 'List',
                request: {
                  url: 'https://a.example',
                  auth: { type: 'bearer', bearer: [{ key: 'token', value: 'sk-live-1' }] }
                }
              }
            ]
          }
        ]
      })
    );
    const preview = previewOf('i1', draft);
    expect(preview).toMatchObject({
      importId: 'i1',
      kind: 'collection',
      name: 'Shop',
      folderCount: 1,
      requestCount: 1,
      variableCount: 1,
      secrets: [{ name: 'bearerToken', hasValue: true }]
    });
    expect(preview.notes).toEqual([expect.stringContaining('Moved 1 secret')]);
    expect(JSON.stringify(preview)).not.toContain('sk-live-1');
  });

  it('says which server comes without its address', () => {
    const servers = [{ url: 'https://a.test' }, { url: 'https://bob:hunter2@b.test' }];
    const { notes } = previewOf('i', draftOf({ openapi: '3.0.3', servers, paths: {} }));
    expect(notes.filter(note => note.includes('base URL'))).toEqual([
      expect.stringMatching(/^b\.test: Left out the base URL/)
    ]);
  });

  it('says that a collection is too large to sync', () => {
    const description = 'x'.repeat(2_000_000);
    const draft = draftOf(
      collectionJson({ item: [{ name: 'A', request: { url: '', description } }] })
    );
    expect(previewOf('i1', draft).notes).toEqual([expect.stringContaining('stays on this device')]);
  });

  it('cuts a long list of notes', () => {
    const draft = draftOf('curl https://a.example');
    draft.notes = Array.from({ length: 60 }, (_, n) => ({
      kind: 'unknown-option',
      name: `--o${n}`
    }));
    const { notes } = previewOf('i1', draft);
    expect(notes).toHaveLength(51);
    expect(notes.at(-1)).toBe('And 10 more like these.');
  });

  it('tells what an environment loses before it is saved', () => {
    const draft = draftOf({ name: 'Dev', values: [{ key: 'a}b', value: '1' }] });
    expect(previewOf('i1', draft).notes).toEqual([expect.stringContaining('Left out 1 variable')]);
  });
});

describe('contentOf', () => {
  const bearer = (value: string) => ({ type: 'bearer', bearer: [{ key: 'token', value }] });
  const draft = () =>
    draftOf(
      collectionJson({
        auth: bearer('literal'),
        variable: [
          { key: 'apiToken', value: 'secret-a', type: 'secret' },
          { key: 'header', value: 'Bearer {{apiToken}}' }
        ],
        item: [
          {
            name: 'Uses {{apiToken}}',
            request: {
              method: 'POST',
              url: 'https://a.example/{{ apiToken }}?k={{apiToken}}',
              description: 'Send {{apiToken}}',
              header: [{ key: 'X-Key', value: '{{apiToken}}-{{other}}' }],
              body: {
                mode: 'raw',
                raw: '{"k":"{{apiToken}}"}',
                options: { raw: { language: 'json' } }
              }
            }
          }
        ]
      })
    );

  it('follows a secret that was given another name, in every template and nowhere else', () => {
    const { auth, variables, items } = collectionOf(draft(), [
      ['apiToken', 'apiToken_2'],
      ['bearerToken', 'bearerToken']
    ]);
    expect(auth).toMatchObject({ token: '{{bearerToken}}' });
    expect(variables).toMatchObject([{ name: 'header', value: 'Bearer {{apiToken_2}}' }]);
    expect(items).toMatchObject([
      {
        name: 'Uses {{apiToken}}',
        docs: { markdown: 'Send {{apiToken}}' },
        request: {
          url: 'https://a.example/{{apiToken_2}}',
          params: [{ name: 'k', value: '{{apiToken_2}}' }],
          headers: [{ value: '{{apiToken_2}}-{{other}}' }],
          body: { text: '{"k":"{{apiToken_2}}"}' }
        }
      }
    ]);
  });

  it('swaps two names at once', () => {
    const swapped = collectionOf(draft(), [
      ['apiToken', 'bearerToken'],
      ['bearerToken', 'apiToken']
    ]);
    expect(swapped.auth).toMatchObject({ token: '{{apiToken}}' });
    expect(swapped.variables[0].value).toBe('Bearer {{bearerToken}}');
  });

  it('renames no reference that never meant a secret of the import', () => {
    const { items } = collectionOf(draft(), [['other', 'other_2']]);
    expect(items[0]).toMatchObject({ request: { headers: [{ value: '{{apiToken}}-{{other}}' }] } });
  });

  it('gives folders and requests ids of their own, so a second import shares none with the first', () => {
    const nested = draftOf(
      collectionJson({ item: [{ name: 'F', item: [{ name: 'R', request: 'https://a.example' }] }] })
    );
    expect(collectionOf(nested).items).toMatchObject([
      { id: 'new-0', name: 'F' },
      { id: 'new-1', parentId: 'new-0', name: 'R' }
    ]);
  });

  it('fits a request to the names too', () => {
    const request = draftOf("curl -H 'Authorization: Bearer abc' https://a.example");
    expect(
      contentOf(request, new Map([['bearerToken', 'bearerToken_2']]), () => 'x')
    ).toMatchObject({
      kind: 'request',
      request: { headers: [{ value: 'Bearer {{bearerToken_2}}' }] }
    });
  });
});

describe('names an import leaves to the reader', () => {
  it('are not taken by a secret moved out of it', () => {
    const draft = draftOf(
      collectionJson({
        item: [
          {
            name: 'A',
            request: {
              url: 'https://a.example',
              header: [{ key: 'Authorization', value: 'Bearer {{bearerToken}}' }]
            }
          },
          {
            name: 'B',
            request: {
              url: 'https://b.example',
              header: [{ key: 'Authorization', value: 'Bearer literal-b' }]
            }
          }
        ]
      })
    );
    expect(draft.secrets).toEqual([{ name: 'bearerToken_2', value: 'literal-b' }]);
    expect(reservedNamesOf(draft)).toEqual(['bearerToken']);
  });

  it('are kept apart in a cURL command too', () => {
    const { secrets } = draftOf(
      "curl -u 'me:{{basicPassword}}' -H 'X-Api-Key: literal' -b 'sid={{xApiKey}}' https://a.example"
    );
    expect(secrets).toEqual([{ name: 'xApiKey_2', value: 'literal' }]);
  });
});
