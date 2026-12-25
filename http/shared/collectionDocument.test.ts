import { describe, expect, it } from 'vitest';
import type { HttpCollection } from './collection.types';
import {
  COLLECTION_MAX_BYTES,
  COLLECTION_WARN_BYTES,
  collectionSize,
  emptyCollection,
  parseCollection,
  serializeCollection
} from './collectionDocument';

function read(document: Record<string, unknown>): {
  collection: HttpCollection;
  isRepaired: boolean;
} {
  const parsed = parseCollection(
    JSON.stringify({ type: 'http-collection', version: 1, variables: [], items: [], ...document })
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed;
}
const folder = (id: string, parentId?: string) => ({ kind: 'folder', id, name: id, parentId });
const request = (id: string, parentId?: string, template: Record<string, unknown> = {}) => ({
  kind: 'request',
  id,
  name: id,
  parentId,
  request: { method: 'GET', url: 'https://a.test/', params: [], headers: [], ...template }
});
const parents = (items: unknown[]) =>
  Object.fromEntries(read({ items }).collection.items.map(item => [item.id, item.parentId]));

describe('reading and writing a collection', () => {
  it('gives back what it read, fields of later versions included', () => {
    const document = {
      type: 'http-collection',
      version: 1,
      color: 'blue',
      variables: [{ id: 'v', name: 'host', value: 'a.test', enabled: false, hint: 1 }],
      auth: { kind: 'hawk', algorithm: 'RS256' },
      items: [
        { ...folder('f'), docs: { markdown: '# F', pinned: true }, icon: 'x' },
        request('r', 'f', {
          body: {
            kind: 'multipart',
            parts: [
              { kind: 'text', id: 'p', name: 'a', value: 'b' },
              { kind: 'stream', id: 'q', from: 'z' }
            ]
          },
          auth: { kind: 'basic', username: 'u', password: '{{pw}}', realm: 'x' },
          settings: { timeoutMs: 5, retries: 3 }
        }),
        request('g', undefined, { body: { kind: 'graphql', query: '{ a }' } }),
        { kind: 'socket', id: 's', parentId: 'f', name: 'S', url: 'wss://a.test' }
      ]
    };
    const parsed = read(document);
    expect(JSON.parse(serializeCollection(parsed.collection))).toEqual(
      JSON.parse(JSON.stringify(document))
    );
    expect(parsed.isRepaired).toBe(false);
    expect(parsed.collection.auth?.kind).toBe('unsupported');
  });

  it('unwraps only what the reader wrapped', () => {
    const lookalike = { kind: 'unsupported', original: { a: 1 }, extra: 2 };
    const document = {
      type: 'http-collection',
      version: 1,
      future: lookalike,
      variables: [{ id: 'v', name: 'a', value: 'b', future: lookalike }],
      auth: lookalike,
      items: [
        { ...folder('f'), auth: lookalike, future: lookalike },
        request('r', 'f', {
          auth: { kind: 'hawk', nested: lookalike },
          body: { kind: 'multipart', parts: [{ id: 'p', ...lookalike }], future: lookalike },
          future: lookalike
        }),
        request('b', undefined, { body: lookalike }),
        { id: 's', name: 's', ...lookalike }
      ]
    };
    const parsed = read(document);
    expect(JSON.parse(serializeCollection(parsed.collection))).toEqual(
      JSON.parse(JSON.stringify(document))
    );
    expect(parsed.isRepaired).toBe(false);
    // A copy, as an editor's store or a message to another process makes, is written the same.
    expect(serializeCollection(structuredClone(parsed.collection))).toBe(
      serializeCollection(parsed.collection)
    );
  });

  it('reads an empty collection, and refuses what it cannot keep safe', () => {
    expect(parseCollection(serializeCollection(emptyCollection()))).toEqual({
      ok: true,
      collection: emptyCollection(),
      isRepaired: false
    });
    expect(parseCollection('{')).toEqual({ ok: false, reason: 'not-json' });
    expect(parseCollection('null')).toEqual({ ok: false, reason: 'not-a-collection' });
    expect(parseCollection('{"type":"http-collection","version":2}')).toEqual({
      ok: false,
      reason: 'newer-version'
    });
  });

  it('measures the UTF-8 size against the sync limit', () => {
    expect(collectionSize('é').state).toBe('ok');
    expect(collectionSize('x'.repeat(COLLECTION_MAX_BYTES + 1)).state).toBe('too-large');
    expect(collectionSize('x'.repeat(COLLECTION_WARN_BYTES)).state).toBe('near-limit');
    expect(collectionSize('x'.repeat(COLLECTION_MAX_BYTES)).state).toBe('near-limit');
    expect(collectionSize('é'.repeat(COLLECTION_MAX_BYTES / 2 + 1)).state).toBe('too-large');
  });
});

describe('repair', () => {
  it('puts an item whose parent is gone or is a request at the top level', () => {
    expect(
      parents([folder('f'), request('ok', 'f'), request('lost', 'gone'), request('odd', 'ok')])
    ).toEqual({ f: undefined, ok: 'f', lost: undefined, odd: undefined });
  });

  it('opens a loop and leaves what hangs below it', () => {
    const items = [folder('a', 'b'), folder('b', 'a'), folder('self', 'self'), request('r', 'a')];
    const expected = { a: undefined, b: undefined, self: undefined, r: 'a' };
    expect(parents(items)).toEqual(expected);
    expect(parents([...items].reverse())).toEqual(expected);
  });

  it('handles a very deep chain of folders', () => {
    const chain = Array.from({ length: 20_000 }, (_, index) =>
      folder(`f${index}`, index === 0 ? undefined : `f${index - 1}`)
    );
    expect(read({ items: chain }).isRepaired).toBe(false);
  });

  it('keeps every copy of a repeated id, under an id that is the same on every device', () => {
    const document = {
      items: [request('r'), request('r'), request('r~2'), { ...request('x'), id: undefined }]
    };
    const { collection, isRepaired } = read(document);
    expect(collection.items.map(item => item.id)).toEqual(['r', 'r~3', 'r~2', 'item~2']);
    expect(isRepaired).toBe(true);
    expect(read(document).collection).toEqual(collection);
    expect(read({ items: collection.items }).isRepaired).toBe(false);
  });

  it('gives nested rows ids, and fills in what a merged body lacks', () => {
    const { collection } = read({
      items: [
        request('r', undefined, {
          headers: [
            { name: 'A', value: 1 },
            { id: 'h', name: 'B' },
            { id: 'h', name: 'C', value: 'c' }
          ],
          params: 'broken',
          body: { kind: 'form', text: 'the other device chose JSON' }
        })
      ]
    });
    const [item] = collection.items;
    if (item.kind !== 'request') throw new Error('expected a request');
    expect(item.request.headers.map(({ id, value }) => [id, value])).toEqual([
      ['field~2', '1'],
      ['h', ''],
      ['h~2', 'c']
    ]);
    expect(item.request.params).toEqual([]);
    expect(item.request.body).toEqual({
      kind: 'form',
      text: 'the other device chose JSON',
      fields: []
    });
  });

  it('moves an unsupported item whose parent is gone, and keeps the rest of it', () => {
    const { collection } = read({
      items: [{ kind: 'socket', id: 's', parentId: 'gone', url: 'x' }]
    });
    expect(JSON.parse(serializeCollection(collection)).items).toEqual([
      { kind: 'socket', id: 's', url: 'x' }
    ]);
  });
});
