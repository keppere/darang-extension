import { describe, expect, it } from 'vitest';
import type { HttpCollection } from './collection.types';
import { emptyCollection } from './collectionDocument';
import { addFolder, addRequest, editRequest } from './collectionEdits';
import { collectionTreeRows, dropTargetOf } from './collectionTree';

function sample(): HttpCollection {
  let collection = addFolder(emptyCollection(), { id: 'users', name: 'Users' });
  collection = addRequest(collection, { id: 'list', name: 'List them', parentId: 'users' });
  collection = addFolder(collection, { id: 'admin', name: 'Admin', parentId: 'users' });
  collection = addRequest(collection, { id: 'ban', name: 'Ban', parentId: 'admin' });
  collection = addRequest(collection, { id: 'health', name: 'Health' });
  return editRequest(collection, 'ban', request => ({
    ...request,
    method: 'POST',
    url: '{{baseUrl}}/bans'
  }));
}

const shown = (collapsed: string[], search?: string) =>
  collectionTreeRows(sample(), new Set(collapsed), search).map(
    ({ item, depth }) => '  '.repeat(depth) + item.id
  );

describe('the rows of the tree', () => {
  it('nests items under their folders and leaves out what is in a closed one', () => {
    expect(shown([])).toEqual(['users', '  list', '  admin', '    ban', 'health']);
    expect(shown(['admin'])).toEqual(['users', '  list', '  admin', 'health']);
    expect(shown(['users'])).toEqual(['users', 'health']);
  });

  it('finds a request by name, method or URL, and opens the folders it is in', () => {
    const found = ['users', '  admin', '    ban'];
    expect(shown(['users'], 'BAN')).toEqual(found);
    expect(shown(['users'], 'post /bans')).toEqual(found);
    expect(shown([], 'nothing')).toEqual([]);
  });

  it('shows all of a folder that matches', () => {
    expect(shown([], 'admin')).toEqual(['users', '  admin', '    ban']);
  });
});

describe('where a drop goes', () => {
  const collection = sample();
  const target = (id: string, ratio: number, collapsed: string[] = []) => {
    const row = collectionTreeRows(collection, new Set(collapsed)).find(r => r.item.id === id);
    if (!row) throw new Error(`no row ${id}`);
    return dropTargetOf(collection, row, ratio);
  };

  it('is before or behind a request', () => {
    expect(target('list', 0.2)).toEqual({ parentId: 'users', beforeId: 'list' });
    expect(target('list', 0.8)).toEqual({ parentId: 'users', beforeId: 'admin' });
    expect(target('health', 0.8)).toEqual({ parentId: undefined, beforeId: undefined });
  });

  it('is before, in or behind a folder', () => {
    expect(target('users', 0.1)).toEqual({ parentId: undefined, beforeId: 'users' });
    expect(target('users', 0.5)).toEqual({ parentId: 'users' });
    expect(target('users', 0.9, ['users'])).toEqual({ parentId: undefined, beforeId: 'health' });
    expect(target('users', 0.9)).toEqual({ parentId: 'users' });
  });
});
