import { readDocument, writeDocument } from '@core/documents/documentCrdt';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { HttpCollection, HttpItem } from './collection.types';
import { parseCollection, serializeCollection } from './collectionDocument';

function read(content: string): HttpCollection {
  const parsed = parseCollection(content);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.collection;
}

/** Two devices edit the same collection apart, then exchange everything. Both must read the same afterwards. */
function merge(
  start: HttpCollection,
  editA: (collection: HttpCollection) => void,
  editB: (collection: HttpCollection) => void
): HttpCollection {
  const saved = (collection: HttpCollection) => ({
    isText: false,
    name: 'API',
    connectionId: null,
    database: null,
    content: serializeCollection(collection)
  });
  const origin = new Y.Doc();
  writeDocument(origin, saved(start));
  const [left, right] = [editA, editB].map(edit => {
    const device = new Y.Doc();
    Y.applyUpdate(device, Y.encodeStateAsUpdate(origin));
    const collection = read(readDocument(device)!.content);
    edit(collection);
    writeDocument(device, saved(collection));
    return device;
  });
  const [fromLeft, fromRight] = [left, right].map(doc => Y.encodeStateAsUpdate(doc));
  Y.applyUpdate(left, fromRight);
  Y.applyUpdate(right, fromLeft);
  const [one, two] = [left, right].map(doc => read(readDocument(doc)!.content));
  expect(one).toEqual(two);
  // What the reader repaired is saved again, and must hold.
  expect(read(serializeCollection(one))).toEqual(one);
  return one;
}

const folder = (id: string): HttpItem => ({ kind: 'folder', id, name: id });
const request = (id: string, parentId?: string): HttpItem => ({
  kind: 'request',
  id,
  parentId,
  name: id,
  request: {
    method: 'POST',
    url: 'https://a.test/',
    params: [],
    headers: [
      { id: 'h1', name: 'A', value: '1' },
      { id: 'h2', name: 'B', value: '2' }
    ],
    body: { kind: 'json', text: '{"a":1,"b":2}' }
  }
});
const collection = (...items: HttpItem[]): HttpCollection => ({
  type: 'http-collection',
  version: 1,
  variables: [],
  items
});
function requestIn(source: HttpCollection, id: string) {
  const item = source.items.find(candidate => candidate.id === id);
  if (item?.kind !== 'request') throw new Error(`no request ${id}`);
  return item.request;
}
const move = (source: HttpCollection, id: string, parentId: string): void => {
  source.items = source.items.map(item => (item.id === id ? { ...item, parentId } : item));
};

describe('merging two devices', () => {
  it('keeps edits to two headers and two places in the body of one request', () => {
    const merged = merge(
      collection(request('r')),
      a => {
        requestIn(a, 'r').headers[0].value = 'one';
        requestIn(a, 'r').body = { kind: 'json', text: '{"a":100,"b":2}' };
      },
      b => {
        requestIn(b, 'r').headers[1].value = 'two';
        requestIn(b, 'r').body = { kind: 'json', text: '{"a":1,"b":200}' };
      }
    );
    expect(requestIn(merged, 'r').headers.map(header => header.value)).toEqual(['one', 'two']);
    expect(requestIn(merged, 'r').body).toEqual({ kind: 'json', text: '{"a":100,"b":200}' });
  });

  it('keeps both folders when each device moved one into the other', () => {
    const merged = merge(
      collection(folder('a'), folder('b'), request('r', 'a')),
      a => move(a, 'a', 'b'),
      b => move(b, 'b', 'a')
    );
    expect(merged.items.map(item => [item.id, item.parentId])).toEqual([
      ['a', undefined],
      ['b', undefined],
      ['r', 'a']
    ]);
  });

  it('keeps a request added to a folder the other device deleted', () => {
    const merged = merge(
      collection(folder('f'), request('old', 'f')),
      a => {
        a.items = [];
      },
      b => {
        b.items.push(request('new', 'f'));
      }
    );
    expect(merged.items.map(item => [item.id, item.parentId])).toEqual([['new', undefined]]);
  });

  it('reads a body whose kind changed on both devices', () => {
    const merged = merge(
      collection(request('r')),
      a => {
        requestIn(a, 'r').body = { kind: 'form', fields: [{ id: 'f', name: 'a', value: 'b' }] };
      },
      b => {
        requestIn(b, 'r').body = { kind: 'file', path: '/tmp/x' };
      }
    );
    expect(['form', 'file']).toContain(requestIn(merged, 'r').body?.kind);
  });
});
