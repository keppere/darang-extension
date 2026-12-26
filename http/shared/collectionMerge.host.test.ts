import { readDocument, writeDocument } from '@core/documents/documentCrdt';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { HttpCollection, HttpItem, HttpRequestItem } from './collection.types';
import { parseCollection, serializeCollection } from './collectionDocument';
import { addRequest, editScript, findRequest } from './collectionEdits';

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
function itemIn(source: HttpCollection, id: string): HttpRequestItem {
  const item = findRequest(source, id);
  if (!item) throw new Error(`no request ${id}`);
  return item;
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

  it('keeps the first check, value and example that each device adds to a new request', () => {
    const add = (name: string) => (source: HttpCollection) => {
      const item = itemIn(source, 'r');
      item.checks?.push({ kind: 'time', id: `check-${name}`, expected: '100' });
      item.captures?.push({ kind: 'header', id: `capture-${name}`, variable: name, name: 'X-Id' });
      item.examples?.push({
        id: `example-${name}`,
        name,
        status: 200,
        statusText: 'OK',
        headers: [],
        body: name
      });
    };
    const start = addRequest(collection(), { id: 'r', name: 'r' });
    const merged = itemIn(merge(start, add('a'), add('b')), 'r');
    for (const list of [merged.checks, merged.captures, merged.examples]) {
      expect(list?.map(({ id }) => id.split('-')[1]).sort()).toEqual(['a', 'b']);
    }
  });

  it('merges two edits of one script by character, and the first of each phase', () => {
    const start = editScript(
      addRequest(collection(), { id: 'r', name: 'r' }),
      'r',
      'before',
      'one();\ntwo();'
    );
    const write = (phase: 'before' | 'after', text: string) => (source: HttpCollection) => {
      source.items = editScript(source, 'r', phase, text).items;
    };
    const both = merge(
      start,
      write('before', 'ONE();\ntwo();'),
      write('before', 'one();\ntwo(2);')
    );
    expect(itemIn(both, 'r').scripts?.before?.text).toBe('ONE();\ntwo(2);');
    const fresh = addRequest(collection(), { id: 'r', name: 'r' });
    const phases = merge(fresh, write('before', 'b()'), write('after', 'a()'));
    expect(itemIn(phases, 'r').scripts).toMatchObject({
      before: { text: 'b()' },
      after: { text: 'a()' }
    });
  });

  it('merges two edits of one check and one example field by field, a body never', () => {
    const start = addRequest(collection(), { id: 'r', name: 'r' });
    itemIn(start, 'r').checks = [
      { kind: 'header', id: 'c', name: 'A', operator: 'equals', expected: '1' }
    ];
    itemIn(start, 'r').examples = [
      { id: 'e', name: 'old', status: 200, statusText: '', headers: [], body: '{"a":1}' }
    ];
    const merged = itemIn(
      merge(
        start,
        a => {
          itemIn(a, 'r').checks = [
            { kind: 'header', id: 'c', name: 'B', operator: 'equals', expected: '1' }
          ];
          itemIn(a, 'r').examples![0].body = '{"b":1}';
        },
        b => {
          itemIn(b, 'r').checks = [
            { kind: 'header', id: 'c', name: 'A', operator: 'equals', expected: '2' }
          ];
          itemIn(b, 'r').examples![0].body = '{"a":2}';
          itemIn(b, 'r').examples![0].name = 'new';
        }
      ),
      'r'
    );
    expect(merged.checks).toMatchObject([{ name: 'B', expected: '2' }]);
    expect(merged.examples).toMatchObject([{ name: 'new' }]);
    expect(['{"b":1}', '{"a":2}']).toContain(merged.examples![0].body);
  });

  it('keeps a check whose kind changed on one device and whose operator changed on the other', () => {
    const start = addRequest(collection(), { id: 'r', name: 'r' });
    itemIn(start, 'r').checks = [
      { kind: 'header', id: 'c', name: 'A', operator: 'equals', expected: '1' }
    ];
    const merged = merge(
      start,
      a => {
        itemIn(a, 'r').checks = [
          { kind: 'body', id: 'c', path: '$.a', operator: 'equals', expected: '1' }
        ];
      },
      b => {
        itemIn(b, 'r').checks = [
          { kind: 'header', id: 'c', name: 'A', operator: 'matches', expected: '1' }
        ];
      }
    );
    // `matches` is no operator for a value of the body, and is not guessed to be another.
    expect(itemIn(merged, 'r').checks).toMatchObject([{ id: 'c', kind: 'unsupported' }]);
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
