import { describe, expect, it } from 'vitest';
import type {
  HttpAuth,
  HttpBody,
  HttpCollection,
  HttpDocs,
  HttpField,
  HttpItem,
  HttpPart,
  HttpRequestItem,
  HttpRequestTemplate
} from '@ext/http/shared/collection.types';
import {
  COLLECTION_TYPE,
  COLLECTION_VERSION,
  emptyCollection
} from '@ext/http/shared/collectionDocument';
import { addRequest, chooseItemEnvironment, editValues } from '@ext/http/shared/collectionEdits';
import { MAX_IMPORT_DEPTH } from './bounds';
import {
  readCollectionJson,
  type ImportedCollection,
  type ImportedRequestItem
} from './readCollectionJson';
import { writeCollectionJson } from './writeCollectionJson';

/** Strips volatile ids and resolves parentIds to parent indices so collections compare by structure. */
function normalizeCollection(collection: HttpCollection): unknown {
  const indexById = new Map(collection.items.map((item, index) => [item.id, index]));
  const stripFields = (fields: readonly HttpField[]) =>
    fields.map(({ name, value, enabled, description }) => ({ name, value, enabled, description }));
  const stripParts = (parts: readonly HttpPart[]) =>
    parts.map(part => {
      if (part.kind === 'text') {
        const { kind, name, value, contentType, enabled } = part;
        return { kind, name, value, contentType, enabled };
      }
      if (part.kind === 'file') {
        const { kind, name, path, contentType, enabled } = part;
        return { kind, name, path, contentType, enabled };
      }
      return { kind: part.kind, original: part.original };
    });
  const stripItem = (item: HttpItem) => {
    const parentIndex = item.parentId !== undefined ? indexById.get(item.parentId) : undefined;
    const scripts = (item as { importedScripts?: unknown }).importedScripts;
    if (item.kind === 'folder') {
      return {
        kind: item.kind,
        parentIndex,
        name: item.name,
        auth: item.auth,
        docs: item.docs,
        importedScripts: scripts
      };
    }
    if (item.kind === 'request') {
      const body =
        item.request.body?.kind === 'form'
          ? { kind: 'form', fields: stripFields(item.request.body.fields) }
          : item.request.body?.kind === 'multipart'
            ? { kind: 'multipart', parts: stripParts(item.request.body.parts) }
            : item.request.body;
      return {
        kind: item.kind,
        parentIndex,
        name: item.name,
        docs: item.docs,
        importedScripts: scripts,
        request: {
          method: item.request.method,
          url: item.request.url,
          params: stripFields(item.request.params),
          headers: stripFields(item.request.headers),
          body,
          auth: item.request.auth
        }
      };
    }
    return item;
  };

  return {
    type: collection.type,
    version: collection.version,
    variables: stripFields(collection.variables),
    auth: collection.auth,
    importedScripts: (collection as ImportedCollection).importedScripts,
    items: collection.items.map(stripItem)
  };
}

function makeCases(): Array<{ label: string; collection: HttpCollection }> {
  const base = (): HttpCollection => ({
    type: COLLECTION_TYPE,
    version: COLLECTION_VERSION,
    variables: [],
    items: []
  });
  const req = (
    id: string,
    name: string,
    extra: { parentId?: string; docs?: HttpDocs; request?: Partial<HttpRequestTemplate> }
  ): HttpRequestItem => ({
    kind: 'request',
    id,
    name,
    ...(extra.parentId ? { parentId: extra.parentId } : {}),
    ...(extra.docs ? { docs: extra.docs } : {}),
    request: {
      method: 'GET',
      url: 'https://api.example.com/x',
      params: [],
      headers: [],
      auth: { kind: 'inherit' },
      ...extra.request
    }
  });

  const scriptedItem: ImportedRequestItem = {
    ...req('r1', 'Inline query', {
      request: { url: 'https://api.example.com/items?inline=1' }
    }),
    importedScripts: [{ listen: 'test', text: 'const ok = true;' }]
  };
  const scriptedCollection: ImportedCollection = {
    ...base(),
    importedScripts: [{ listen: 'prerequest', text: '// root script' }],
    items: [scriptedItem]
  };

  return [
    { label: 'empty collection', collection: base() },
    {
      label: 'variables with disabled and descriptions',
      collection: {
        ...base(),
        variables: [
          { id: 'v1', name: 'baseUrl', value: 'https://api.example.com', description: 'Root URL' },
          { id: 'v2', name: 'debug', value: 'true', enabled: false }
        ]
      }
    },
    {
      label: 'root auth, folder auth, OAuth2 client-credentials and unsupported auth',
      collection: {
        ...base(),
        auth: { kind: 'bearer', token: '{{rootToken}}' },
        items: [
          {
            kind: 'folder',
            id: 'f1',
            name: 'Basic folder',
            auth: { kind: 'basic', username: 'alice', password: '{{basicPass}}' },
            docs: { markdown: '# Folder docs' }
          },
          req('r1', 'Inherit auth', { parentId: 'f1', request: { url: '{{baseUrl}}/users' } }),
          req('r2', 'Params + query key', {
            request: {
              url: 'https://api.example.com/search',
              params: [
                { id: 'p1', name: 'q', value: 'otters', description: 'Search term' },
                { id: 'p2', name: 'draft', value: '1', enabled: false }
              ],
              headers: [{ id: 'h1', name: 'Accept', value: 'application/json' }],
              auth: { kind: 'api-key', placement: 'query', name: 'api_key', value: '{{myKey}}' }
            }
          }),
          req('r3', 'OAuth2 client credentials', {
            request: {
              method: 'POST',
              auth: {
                kind: 'oauth2',
                grant: 'client-credentials',
                authorizationUrl: 'https://auth.example.com/authorize',
                tokenUrl: 'https://auth.example.com/token',
                clientId: 'client-1',
                clientSecret: '{{clientSecret}}',
                scope: 'jobs:write'
              }
            }
          }),
          req('r4', 'Unsupported auth kept verbatim', {
            request: {
              auth: {
                kind: 'unsupported',
                original: { type: 'edgegrid', edgegrid: [{ key: 'region', value: 'us-east-1' }] }
              }
            }
          })
        ]
      }
    },
    {
      label: 'nested folders and all body shapes',
      collection: {
        ...base(),
        items: [
          { kind: 'folder', id: 'f1', name: 'Level 1', auth: { kind: 'inherit' } },
          { kind: 'folder', id: 'f2', parentId: 'f1', name: 'Level 2', auth: { kind: 'inherit' } },
          req('r_json', 'JSON', {
            parentId: 'f2',
            docs: { markdown: 'Creates a record' },
            request: {
              method: 'POST',
              headers: [{ id: 'h1', name: 'Authorization', value: 'Bearer {{tok}}' }],
              body: { kind: 'json', text: '{"ok":true,"nested":[1,2,3]}' }
            }
          }),
          req('r_xml', 'XML text', {
            parentId: 'f2',
            request: {
              method: 'PUT',
              body: { kind: 'text', text: '<item id="1"/>', contentType: 'application/xml' }
            }
          }),
          req('r_csv', 'Custom contentType text', {
            parentId: 'f1',
            request: {
              method: 'POST',
              body: { kind: 'text', text: 'a,b\n1,2', contentType: 'text/csv' }
            }
          }),
          req('r_form', 'Form URL-encoded', {
            request: {
              method: 'POST',
              body: {
                kind: 'form',
                fields: [
                  { id: 'bf1', name: 'a', value: '1', description: 'First' },
                  { id: 'bf2', name: 'b', value: '2', enabled: false }
                ]
              }
            }
          }),
          req('r_mp', 'Multipart', {
            request: {
              method: 'POST',
              body: {
                kind: 'multipart',
                parts: [
                  {
                    kind: 'text',
                    id: 'mp1',
                    name: 'note',
                    value: 'hello',
                    contentType: 'text/plain'
                  },
                  {
                    kind: 'file',
                    id: 'mp2',
                    name: 'doc',
                    path: '',
                    contentType: 'application/pdf'
                  },
                  { kind: 'text', id: 'mp3', name: 'off', value: 'x', enabled: false }
                ]
              }
            }
          }),
          req('r_file', 'File body', {
            request: {
              method: 'PUT',
              body: { kind: 'file', path: '', contentType: 'application/octet-stream' }
            }
          })
        ]
      }
    },
    {
      label: 'inline query in URL with empty params and preserved scripts',
      collection: scriptedCollection
    }
  ];
}

describe('writeCollectionJson round-trip', () => {
  for (const { label, collection } of makeCases()) {
    it(`round-trips cleanly: ${label}`, () => {
      const { json: exported } = writeCollectionJson(collection, label);
      const reimported = readCollectionJson(exported);
      expect(reimported.ok).toBe(true);
      if (!reimported.ok) return;
      expect(reimported.secrets).toEqual([]);
      expect(normalizeCollection(reimported.collection)).toEqual(normalizeCollection(collection));
    });
  }

  it('round-trips a matrix of auth, body, method and nesting combinations', () => {
    const auths: HttpAuth[] = [
      { kind: 'none' },
      { kind: 'inherit' },
      { kind: 'basic', username: 'u', password: '{{p}}' },
      { kind: 'bearer', token: '{{t}}' },
      { kind: 'api-key', placement: 'header', name: 'X-Key', value: '{{k}}' },
      { kind: 'api-key', placement: 'query', name: 'api_key', value: '{{k}}' },
      {
        kind: 'oauth2',
        grant: 'authorization-code',
        authorizationUrl: 'https://auth.test/a',
        tokenUrl: 'https://auth.test/t',
        clientId: 'c',
        clientSecret: '{{s}}',
        scope: 'all'
      },
      {
        kind: 'oauth2',
        grant: 'authorization-code',
        authorizationUrl: 'https://auth.test/a',
        tokenUrl: 'https://auth.test/t',
        clientId: 'c',
        clientSecret: '{{s}}',
        scope: 'all',
        clientAuthentication: 'body',
        redirectUrl: 'http://127.0.0.1:8080/callback'
      }
    ];
    const bodies: Array<HttpBody | undefined> = [
      undefined,
      { kind: 'json', text: '{"k":1}' },
      { kind: 'text', text: 'hello', contentType: 'text/plain' },
      { kind: 'text', text: '<b/>', contentType: 'text/html' },
      { kind: 'form', fields: [{ id: '1', name: 'a', value: 'b' }] },
      { kind: 'multipart', parts: [{ kind: 'text', id: '1', name: 'x', value: 'y' }] },
      { kind: 'file', path: '' }
    ];
    const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

    for (let i = 0; i < auths.length * bodies.length; i++) {
      const auth = auths[i % auths.length];
      const body = bodies[Math.floor(i / auths.length)];
      const method = methods[i % methods.length];
      const collection: HttpCollection = {
        type: COLLECTION_TYPE,
        version: COLLECTION_VERSION,
        variables: [{ id: 'v', name: 'host', value: 'https://api.test' }],
        items: [
          { kind: 'folder', id: 'f', name: `Folder ${i}`, auth: { kind: 'inherit' } },
          {
            kind: 'request',
            id: 'r',
            parentId: 'f',
            name: `Req ${i}`,
            request: { method, url: '{{host}}/r', params: [], headers: [], body, auth }
          }
        ]
      };
      const reimported = readCollectionJson(writeCollectionJson(collection).json);
      expect(reimported.ok).toBe(true);
      if (!reimported.ok) return;
      expect(reimported.secrets).toEqual([]);
      expect(normalizeCollection(reimported.collection)).toEqual(normalizeCollection(collection));
    }
  });

  it('keeps secret references as {{references}} and clears local file paths on export', () => {
    const collection: HttpCollection = {
      type: COLLECTION_TYPE,
      version: COLLECTION_VERSION,
      variables: [],
      auth: { kind: 'bearer', token: '{{apiToken}}' },
      items: [
        {
          kind: 'request',
          id: 'r1',
          name: 'Upload',
          request: {
            method: 'POST',
            url: 'https://api.example.com/upload',
            params: [],
            headers: [],
            body: { kind: 'file', path: '/home/user/private.key' }
          }
        }
      ]
    };
    const { json } = writeCollectionJson(collection);
    expect(json).toContain('{{apiToken}}');
    expect(json).not.toContain('/home/user/private.key');
  });

  it('percent-encodes exported query params while preserving {{refs}}, places query before #, and keeps inline query when all params disabled', () => {
    const collection: HttpCollection = {
      type: COLLECTION_TYPE,
      version: COLLECTION_VERSION,
      variables: [],
      items: [
        {
          kind: 'request',
          id: 'r1',
          name: 'Encoded + fragment',
          request: {
            method: 'GET',
            url: 'https://api.example.com/search#top',
            params: [
              { id: 'p1', name: 'q name', value: 'a&b {{var}}' },
              { id: 'p2', name: 'off', value: '1', enabled: false }
            ],
            headers: [],
            auth: { kind: 'inherit' }
          }
        },
        {
          kind: 'request',
          id: 'r2',
          name: 'Inline query + disabled params',
          request: {
            method: 'GET',
            url: 'https://api.example.com/items?inline=1#sec',
            params: [{ id: 'p3', name: 'draft', value: 'true', enabled: false }],
            headers: [],
            auth: { kind: 'inherit' }
          }
        }
      ]
    };

    const { json } = writeCollectionJson(collection);
    const parsed = JSON.parse(json) as {
      item: Array<{ request: { url: { raw: string } } }>;
    };
    expect(parsed.item[0].request.url.raw).toBe(
      'https://api.example.com/search?q%20name=a%26b%20{{var}}#top'
    );
    expect(parsed.item[1].request.url.raw).toBe('https://api.example.com/items?inline=1#sec');

    const reimported = readCollectionJson(json);
    expect(reimported.ok).toBe(true);
    if (!reimported.ok) return;
    expect(normalizeCollection(reimported.collection)).toEqual(normalizeCollection(collection));
  });

  it('says that environments and values of single items are not in the file', () => {
    let collection = addRequest(emptyCollection(), { id: 'r1', name: 'One' });
    collection = addRequest(collection, { id: 'r2', name: 'Two' });
    collection = chooseItemEnvironment(collection, 'r1', 'e1');
    collection = editValues(collection, 'r2', [{ id: 'v', name: 'limit', value: '1' }]);
    const { notes } = writeCollectionJson(collection);
    expect(notes).toContainEqual({ kind: 'own-environments-omitted', count: 2 });
  });

  it('cuts only the edge closing a folder cycle, flattens folders beyond MAX_IMPORT_DEPTH, and notes skipped unsupported items', () => {
    const cyclic: HttpCollection = {
      type: COLLECTION_TYPE,
      version: COLLECTION_VERSION,
      variables: [],
      items: [
        { kind: 'folder', id: 'a', parentId: 'b', name: 'A' },
        { kind: 'folder', id: 'b', parentId: 'a', name: 'B' },
        { kind: 'unsupported', id: 'u1', name: 'Future', original: { kind: 'future' } }
      ]
    };
    const cyclicOut = writeCollectionJson(cyclic);
    const cyclicDoc = JSON.parse(cyclicOut.json) as {
      item: Array<{ name: string; item: Array<{ name: string }> }>;
    };
    expect(cyclicDoc.item).toHaveLength(1);
    expect(cyclicDoc.item[0].name).toBe('B');
    expect(cyclicDoc.item[0].item.map(c => c.name)).toEqual(['A']);
    expect(cyclicOut.notes).toContainEqual({ kind: 'unsupported-items-skipped', count: 1 });

    const deepItems: HttpItem[] = Array.from({ length: MAX_IMPORT_DEPTH + 15 }, (_, idx) => ({
      kind: 'folder',
      id: `f${idx + 1}`,
      ...(idx > 0 ? { parentId: `f${idx}` } : {}),
      name: `F${idx + 1}`
    }));
    const deepOut = writeCollectionJson({
      type: COLLECTION_TYPE,
      version: COLLECTION_VERSION,
      variables: [],
      items: deepItems
    });
    expect(deepOut.notes).toContainEqual({ kind: 'folders-flattened', count: 15 });
    expect(() => JSON.parse(deepOut.json)).not.toThrow();
  });
});
