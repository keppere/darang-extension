import { describe, expect, it } from 'vitest';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { serializeCollection } from '@ext/http/shared/collectionDocument';
import {
  addFolder,
  addRequest,
  deleteItem,
  editRequest,
  moveItem,
  renameItem
} from '@ext/http/shared/collectionEdits';
import { compareSnapshots } from './compareSnapshots';
import type { FolderChoices } from './folder.types';
import { mergeSnapshots } from './mergeSnapshots';
import { COLLECTION_KEY, emptySnapshot, snapshotOf } from './snapshot';
import { randomCollection, seeded } from './testing/randomCollection';

type Edit = (collection: HttpCollection) => HttpCollection;

const empty: HttpCollection = { type: 'http-collection', version: 1, variables: [], items: [] };
const base = ['a', 'b', 'c'].reduce(
  (collection, id) => addRequest(collection, { id, name: id }),
  addFolder(empty, { id: 'f', name: 'f' })
);
const snap = (collection: HttpCollection, name = 'Shop') =>
  snapshotOf(name, serializeCollection(collection));
const merge = (darang: Edit, folder: Edit, choices: FolderChoices = {}) =>
  mergeSnapshots(
    { base: snap(base), darang: snap(darang(base)), folder: snap(folder(base)) },
    choices
  );
const same: Edit = collection => collection;
const url =
  (id: string, value: string): Edit =>
  collection =>
    editRequest(collection, id, request => ({ ...request, url: value }));
const method =
  (id: string, value: string): Edit =>
  collection =>
    editRequest(collection, id, request => ({ ...request, method: value }));

describe('one side changed', () => {
  it.each<Edit>([
    url('a', 'x'),
    collection => deleteItem(collection, 'b'),
    collection => moveItem(collection, 'c', { beforeId: 'a' }),
    collection => moveItem(collection, 'c', { parentId: 'f' }),
    collection => addRequest(collection, { id: 'n', name: 'n', parentId: 'f' })
  ])('it is taken', edit => {
    const wanted = snap(edit(base));
    for (const { snapshot, conflicts } of [
      merge(edit, same),
      merge(same, edit),
      merge(edit, edit)
    ]) {
      expect(snapshot).toEqual(wanted);
      expect([...snapshot.items.keys()]).toEqual([...wanted.items.keys()]);
      expect(conflicts).toEqual([]);
    }
  });

  it('it is taken for any two collections', () => {
    const random = seeded(21);
    for (let round = 0; round < 60; round++) {
      const [old, next] = [snap(randomCollection(random, 9)), snap(randomCollection(random, 9))];
      for (const sides of [
        { base: old, darang: old, folder: next },
        { base: old, darang: next, folder: old },
        { base: emptySnapshot(), darang: next, folder: next }
      ]) {
        const { snapshot, conflicts } = mergeSnapshots(sides, {});
        expect(conflicts).toEqual([]);
        expect([...snapshot.items]).toEqual([...next.items]);
      }
    }
  });
});

describe('both sides changed', () => {
  it('takes changes to different requests, and to different parts of one', () => {
    const { snapshot, conflicts } = merge(
      collection => method('a', 'POST')(url('b', 'mine')(collection)),
      collection => url('a', 'theirs')(renameItem(collection, 'c', 'C'))
    );
    expect(conflicts).toEqual([]);
    expect(snapshot.items.get('a')).toMatchObject({ request: { method: 'POST', url: 'theirs' } });
    expect(snapshot.items.get('b')).toMatchObject({ request: { url: 'mine' } });
    expect(snapshot.items.get('c')).toMatchObject({ name: 'C' });
  });

  it('asks where they changed the same value, and takes the rest from both', () => {
    const mine: Edit = collection => method('a', 'POST')(url('a', 'mine')(collection));
    const { conflicts, snapshot } = merge(mine, url('a', 'theirs'));
    expect(conflicts).toEqual([
      { key: 'a', label: 'a', kind: 'changed', places: ['request.url'], choice: undefined }
    ]);
    expect(snapshot.items.get('a')).toMatchObject({ request: { url: 'mine' } });
    const chosen = merge(mine, url('a', 'theirs'), { a: 'folder' });
    expect(chosen.conflicts[0].choice).toBe('folder');
    expect(chosen.snapshot.items.get('a')).toMatchObject({
      request: { method: 'POST', url: 'theirs' }
    });
  });

  it('takes a key that every object has something under for a plain one', () => {
    const later = (item: object) =>
      snapshotOf('Shop', JSON.stringify({ ...base, items: [{ ...item, id: 'z' }] }));
    const [old, changed] = [{ kind: 'later' }, { kind: 'later', toString: 'x' }].map(later);
    const { conflicts, snapshot } = mergeSnapshots({ base: old, darang: old, folder: changed }, {});
    expect(conflicts).toEqual([]);
    expect(snapshot.items.get('z')).toMatchObject({ toString: 'x' });
  });

  it('never mixes two kinds of body', () => {
    const body =
      (value: object): Edit =>
      collection =>
        editRequest(collection, 'a', request => ({
          ...request,
          body: value as typeof request.body
        }));
    const { conflicts } = merge(
      body({ kind: 'json', text: '1' }),
      body({ kind: 'form', fields: [] })
    );
    expect(conflicts[0].places).toEqual(['request.body']);
  });

  it('asks before an edit is lost to a deletion', () => {
    const remove: Edit = collection => deleteItem(collection, 'a');
    const here = merge(remove, url('a', 'x'));
    expect(here.conflicts[0]).toMatchObject({ kind: 'deleted-in-darang', label: 'a' });
    expect(merge(remove, url('a', 'x'), { a: 'folder' }).snapshot.items.has('a')).toBe(true);
    const there = merge(url('a', 'x'), remove, { a: 'folder' });
    expect(there.conflicts[0]).toMatchObject({ kind: 'deleted-in-folder' });
    expect(there.snapshot.items.has('a')).toBe(false);
  });

  it('keeps a request added to a folder the other side deleted, and both folders of a loop', () => {
    const added = merge(
      collection => deleteItem(collection, 'f'),
      collection => addRequest(collection, { id: 'n', name: 'n', parentId: 'f' })
    );
    expect(added.snapshot.items.get('n')?.parentId).toBeUndefined();
    const two = addFolder(base, { id: 'g', name: 'g' });
    const { snapshot } = mergeSnapshots(
      {
        base: snap(two),
        darang: snap(moveItem(two, 'f', { parentId: 'g' })),
        folder: snap(moveItem(two, 'g', { parentId: 'f' }))
      },
      {}
    );
    expect([...snapshot.items.keys()].sort()).toEqual(['a', 'b', 'c', 'f', 'g']);
  });

  it('puts what each side added beside its neighbour, and keeps the order of the side that changed it', () => {
    const { snapshot, reordered } = merge(
      collection => moveItem(collection, 'c', { beforeId: 'a' }),
      collection => moveItem(addRequest(collection, { id: 'n', name: 'n' }), 'n', { beforeId: 'b' })
    );
    expect([...snapshot.items.keys()]).toEqual(['f', 'c', 'a', 'n', 'b']);
    expect(reordered).toEqual([]);
    const both = merge(
      collection => moveItem(collection, 'c', { beforeId: 'a' }),
      collection => moveItem(collection, 'b', { beforeId: 'a' })
    );
    expect([...both.snapshot.items.keys()]).toEqual(['f', 'c', 'a', 'b']);
    expect(both.reordered).toEqual(['The collection itself']);
  });

  it('merges variables one by one, and asks about the name', () => {
    const variable =
      (id: string): Edit =>
      collection => ({ ...collection, variables: [{ id, name: id, value: id }] });
    const { snapshot, conflicts } = mergeSnapshots(
      {
        base: snap(base),
        darang: snap(variable('x')(base), 'Mine'),
        folder: snap(variable('y')(base), 'Theirs')
      },
      { [COLLECTION_KEY]: 'folder' }
    );
    expect(snapshot.header.name).toBe('Theirs');
    expect(snapshot.header.variables).toHaveLength(2);
    expect(conflicts).toMatchObject([{ key: COLLECTION_KEY, places: ['name'], choice: 'folder' }]);
  });

  it('without an earlier state, brings two copies together and asks where they differ', () => {
    const { snapshot, conflicts } = mergeSnapshots(
      {
        base: emptySnapshot(),
        darang: snap(url('a', 'mine')(deleteItem(base, 'b'))),
        folder: snap(url('a', 'theirs')(base))
      },
      {}
    );
    expect([...snapshot.items.keys()]).toEqual(['f', 'a', 'b', 'c']);
    expect(conflicts.map(({ key }) => key)).toEqual(['a']);
  });
});

it('says what a change is, by the names from the top', () => {
  const inside = addRequest(base, { id: 'n', name: 'n', parentId: 'f' });
  const after = [
    url('a', 'x'),
    (collection: HttpCollection) => deleteItem(collection, 'b'),
    (collection: HttpCollection) => moveItem(collection, 'c', { beforeId: 'f' })
  ].reduce((collection, edit) => edit(collection), inside);
  expect(compareSnapshots(snap(base), snap(after))).toEqual([
    { change: 'moved', label: 'c' },
    { change: 'added', label: 'f / n' },
    { change: 'changed', label: 'a' },
    { change: 'removed', label: 'b' }
  ]);
});
