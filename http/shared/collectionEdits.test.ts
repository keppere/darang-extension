import { describe, expect, it } from 'vitest';
import type { HttpCollection } from './collection.types';
import { parseCollection, serializeCollection } from './collectionDocument';
import {
  addFolder,
  addRequest,
  canMoveTo,
  deleteItem,
  duplicateItem,
  editRequest,
  findItem,
  freeName,
  moveItem,
  renameItem,
  shiftItem
} from './collectionEdits';

/** Folder a (request a1, folder b (request b1)), an item from a newer version with a request in it, request c. */
const SAVED = {
  type: 'http-collection',
  version: 1,
  variables: [],
  fromTheFuture: { keep: true },
  items: [
    { kind: 'folder', id: 'a', name: 'A', colour: 'red' },
    {
      kind: 'request',
      id: 'a1',
      parentId: 'a',
      name: 'A1',
      stars: 3,
      request: { method: 'GET', url: '/a1', params: [], headers: [], priority: 'high' }
    },
    { kind: 'folder', id: 'b', parentId: 'a', name: 'B' },
    {
      kind: 'request',
      id: 'b1',
      parentId: 'b',
      name: 'B1',
      request: { method: 'POST', url: '/b1', params: [], headers: [] }
    },
    { kind: 'socket', id: 's', name: 'S', channel: 'news' },
    {
      kind: 'request',
      id: 's1',
      parentId: 's',
      name: 'S1',
      request: { method: 'GET', url: '/s1', params: [], headers: [] }
    },
    {
      kind: 'request',
      id: 'c',
      name: 'C',
      request: { method: 'GET', url: '/c', params: [], headers: [] }
    }
  ]
};

function load(): HttpCollection {
  const parsed = parseCollection(JSON.stringify(SAVED));
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.collection;
}

/** The tree as `id(children)`, in order. */
function outline(collection: HttpCollection, parentId?: string): string {
  return collection.items
    .filter(item => item.parentId === parentId)
    .map(({ id }) => {
      const below = outline(collection, id);
      return below ? `${id}(${below})` : id;
    })
    .join(' ');
}

const saved = (collection: HttpCollection) => JSON.parse(serializeCollection(collection));
const counter = () => {
  let n = 0;
  return () => `new${++n}`;
};

describe('adding', () => {
  it('puts a folder and a request at the end of a folder, or of the top level when the folder is gone', () => {
    let collection = addFolder(load(), { id: 'f', name: 'F', parentId: 'b' });
    collection = addRequest(collection, { id: 'r', name: 'R', parentId: 'gone' });
    expect(outline(collection)).toBe('a(a1 b(b1 f)) s(s1) c r');
  });

  it('does not add to an item that holds nothing', () => {
    expect(outline(addRequest(load(), { id: 'r', name: 'R', parentId: 'c' }))).toBe(
      'a(a1 b(b1)) s(s1) c r'
    );
  });

  it('finds a name no sibling has', () => {
    const collection = addRequest(load(), { id: 'r', name: 'New request' });
    expect(freeName(collection, undefined, 'New request')).toBe('New request 2');
    expect(freeName(collection, 'a', 'New request')).toBe('New request');
  });
});

describe('renaming and editing', () => {
  it('trims the name, and changes nothing for an empty or the same one', () => {
    const collection = load();
    expect(findItem(renameItem(collection, 'c', ' Z '), 'c')?.name).toBe('Z');
    expect(renameItem(collection, 'c', '  ')).toBe(collection);
    expect(renameItem(collection, 'c', 'C')).toBe(collection);
  });

  it('does not rename an item of an unknown kind', () => {
    const collection = load();
    expect(renameItem(collection, 's', 'Z')).toBe(collection);
  });

  it('edits a request and leaves the other items as they were', () => {
    const collection = load();
    const edited = editRequest(collection, 'a1', request => ({ ...request, url: '/new' }));
    expect(findItem(edited, 'a1')).toMatchObject({ request: { url: '/new', method: 'GET' } });
    expect(findItem(edited, 'b1')).toBe(findItem(collection, 'b1'));
    expect(editRequest(collection, 'a1', request => request)).toBe(collection);
    expect(editRequest(collection, 'a', request => ({ ...request, url: '/new' }))).toBe(collection);
  });
});

describe('moving', () => {
  it('moves into a folder, before an item and to the end of the top level', () => {
    const collection = load();
    expect(outline(moveItem(collection, 'c', { parentId: 'b' }))).toBe('a(a1 b(b1 c)) s(s1)');
    expect(outline(moveItem(collection, 'c', { parentId: 'a', beforeId: 'a1' }))).toBe(
      'a(c a1 b(b1)) s(s1)'
    );
    expect(outline(moveItem(collection, 'b', {}))).toBe('a(a1) s(s1) c b(b1)');
  });

  it('refuses a folder inside itself, a request as a folder and a sibling that is elsewhere', () => {
    const collection = load();
    for (const [id, target] of [
      ['a', { parentId: 'a' }],
      ['a', { parentId: 'b' }],
      ['a', { parentId: 'c' }],
      ['c', { parentId: 'a', beforeId: 'b1' }],
      ['c', { parentId: 'gone' }],
      ['gone', {}]
    ] as const) {
      expect(canMoveTo(collection, id, target)).toBe(false);
      expect(moveItem(collection, id, target)).toBe(collection);
    }
  });

  it('is no edit when the item is there already, and no place to drop it', () => {
    const collection = load();
    expect(canMoveTo(collection, 'a1', { parentId: 'a', beforeId: 'b' })).toBe(false);
    expect(canMoveTo(collection, 'a1', { parentId: 'a', beforeId: 'a1' })).toBe(false);
    expect(canMoveTo(collection, 'c', {})).toBe(false);
    expect(canMoveTo(collection, 'a', {})).toBe(true);
    expect(moveItem(collection, 'a1', { parentId: 'a', beforeId: 'b' })).toBe(collection);
    expect(moveItem(collection, 'a1', { parentId: 'a', beforeId: 'a1' })).toBe(collection);
    expect(moveItem(collection, 'c', {})).toBe(collection);
  });

  it('moves one step at a time', () => {
    const collection = load();
    expect(outline(shiftItem(collection, 'c', 'up'))).toBe('a(a1 b(b1)) c s(s1)');
    expect(outline(shiftItem(collection, 'a', 'down'))).toBe('s(s1) a(a1 b(b1)) c');
    expect(outline(shiftItem(collection, 'b1', 'out'))).toBe('a(a1 b b1) s(s1) c');
    const beside = moveItem(collection, 'c', { beforeId: 's' });
    expect(outline(shiftItem(beside, 'c', 'in'))).toBe('a(a1 b(b1) c) s(s1)');
  });

  it('stays at the ends, and does not go into what is no folder', () => {
    const collection = load();
    expect(shiftItem(collection, 'a', 'up')).toBe(collection);
    expect(shiftItem(collection, 'c', 'down')).toBe(collection);
    expect(shiftItem(collection, 'c', 'in')).toBe(collection);
    expect(shiftItem(collection, 'c', 'out')).toBe(collection);
  });
});

describe('duplicating', () => {
  it('copies a folder with what is in it, right behind it, under new ids', () => {
    const { collection, copyId } = duplicateItem(load(), 'a', counter());
    expect(copyId).toBe('new1');
    const copy = findItem(collection, 'new1');
    expect(copy).toMatchObject({ name: 'A copy', colour: 'red' });
    expect(collection.items).toHaveLength(SAVED.items.length + 4);
    expect(outline(collection)).toMatch(
      /^a\(a1 b\(b1\)\) new\d\(new\d new\d\(new\d\)\) s\(s1\) c$/
    );
    expect(new Set(collection.items.map(item => item.id)).size).toBe(collection.items.length);
  });

  it('copies an item of an unknown kind whole', () => {
    const { collection, copyId } = duplicateItem(load(), 's', counter());
    expect(saved(collection).items.find((item: { id: string }) => item.id === copyId)).toEqual({
      kind: 'socket',
      id: copyId,
      name: 'S',
      channel: 'news'
    });
  });
});

describe('deleting', () => {
  it('takes everything below the item with it', () => {
    expect(outline(deleteItem(load(), 'a'))).toBe('s(s1) c');
    expect(outline(deleteItem(load(), 's'))).toBe('a(a1 b(b1)) c');
  });
});

it('keeps what this version does not know through every edit', () => {
  let collection = load();
  collection = addFolder(collection, { id: 'f', name: 'F' });
  collection = renameItem(collection, 'a', 'Renamed');
  collection = moveItem(collection, 's', { parentId: 'f' });
  collection = shiftItem(collection, 'a1', 'down');
  collection = editRequest(collection, 'a1', request => ({ ...request, method: 'PUT' }));
  collection = deleteItem(collection, 'c');
  const { fromTheFuture, items } = saved(collection);
  const byId = Object.fromEntries(items.map((item: { id: string }) => [item.id, item]));
  expect(fromTheFuture).toEqual({ keep: true });
  expect(byId.a).toMatchObject({ name: 'Renamed', colour: 'red' });
  expect(byId.a1).toMatchObject({ stars: 3, request: { method: 'PUT', priority: 'high' } });
  expect(byId.s).toEqual({ kind: 'socket', id: 's', parentId: 'f', name: 'S', channel: 'news' });
});
