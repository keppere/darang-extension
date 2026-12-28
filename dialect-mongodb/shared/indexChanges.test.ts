import { describe, expect, it } from 'vitest';
import {
  changeCommand,
  changeProblem,
  changesSummary,
  copiedIndexForm,
  indexChangesReducer,
  indexKeysText,
  NO_INDEX_CHANGES,
  readIndexKeys,
  saveSteps,
  type IndexChanges,
  type IndexChangesAction
} from './indexChanges';
import type { MongoIndex } from './indexOps';
import { searchIndexFormOf } from './searchIndexForm';
import type { MongoSearchIndex } from './searchIndexOps';

const index = (name: string, field: string, more: Partial<MongoIndex> = {}): MongoIndex => ({
  name,
  keys: [{ field, direction: '1' }],
  isUnique: false,
  isSparse: false,
  isHidden: false,
  isBuilding: false,
  ...more
});
const SEARCH: MongoSearchIndex = {
  name: 'default',
  kind: 'search',
  status: 'READY',
  isQueryable: true,
  definitionEjson: '{"mappings":{"dynamic":true}}'
};
const after = (...actions: IndexChangesAction[]): IndexChanges =>
  actions.reduce(indexChangesReducer, NO_INDEX_CHANGES);
const on = (field: string, name?: string): IndexChangesAction => ({
  type: 'add',
  start: { keys: [{ field, kind: 'asc' }], name }
});

describe('changing indexes', () => {
  it('opens a new one, and takes a change back by making it again', () => {
    const added = after({ type: 'add' });
    expect(added.openId).toBe(added.list[0].id);
    const a = index('a_1', 'a');
    expect(after({ type: 'toggleHidden', index: a }).list).toMatchObject([
      { kind: 'setHidden', index: 'a_1', isHidden: true }
    ]);
    expect(after(...Array(2).fill({ type: 'toggleHidden', index: a })).list).toEqual([]);
    expect(after(...Array(2).fill({ type: 'toggleDrop', index: 'a_1' })).list).toEqual([]);
  });

  it('drops an index in place of hiding it', () => {
    const { list } = after(
      { type: 'toggleHidden', index: index('a_1', 'a') },
      { type: 'toggleDrop', index: 'a_1' }
    );
    expect(list.map(({ kind }) => kind)).toEqual(['drop']);
  });

  it('keeps one new definition per search index, and none that is the old one', () => {
    const edit = (definition: string): IndexChangesAction => ({
      type: 'editSearch',
      index: SEARCH,
      definition
    });
    const { list } = after(edit('{ mappings: { dynamic: false }'), edit('{ a: 1 }'));
    expect(list).toMatchObject([{ kind: 'editSearch', previousEjson: SEARCH.definitionEjson }]);
    expect(after(edit('{ a: 1 }'), edit(searchIndexFormOf(SEARCH).definition)).list).toEqual([]);
  });

  it('forgets a problem once what it is about was changed', () => {
    const added = after({ type: 'add' });
    const { id } = added.list[0];
    const failed = indexChangesReducer(added, { type: 'failed', id, problem: 'no' });
    expect(failed.list[0].problem).toBe('no');
    const keys = [{ field: 'b', kind: 'desc' as const }];
    const edited = indexChangesReducer(failed, { type: 'setKeys', id, keys });
    expect(edited.list[0].problem).toBeUndefined();
    expect(changeProblem(edited.list[0])).toBeUndefined();
    expect(changeProblem(added.list[0])).toBe('Every key needs a field');
  });
});

describe('the keys of an index as text', () => {
  it('reads what it writes, in order', () => {
    const keys = [
      { field: 'customer.city', kind: 'asc' as const },
      { field: 'total', kind: 'desc' as const },
      { field: 'place', kind: '2dsphere' as const }
    ];
    const text = indexKeysText(keys);
    expect(text).toBe('{ "customer.city": 1, total: -1, place: "2dsphere" }');
    expect(readIndexKeys(text)).toEqual({ ok: true, keys });
  });

  it.each([
    ['{ a: 2 }', '"a" is none of'],
    ['', 'needs a key'],
    ['{ a: ', '']
  ])('refuses %s', (text, problem) => {
    const read = readIndexKeys(text);
    expect(read).toMatchObject({ ok: false, problem: expect.stringContaining(problem) });
  });
});

describe('a copy of an index', () => {
  it('has its keys and options, and no name', () => {
    const copy = copiedIndexForm(
      index('a_1', 'a', {
        isUnique: true,
        expireAfterSeconds: 60,
        partialFilterEjson: '{"b":true}'
      })
    );
    expect(copy).toMatchObject({
      name: '',
      isUnique: true,
      expireAfter: '60',
      partialFilter: '{ b: true }',
      keys: [{ field: 'a', kind: 'asc' }]
    });
  });

  it('is not made where the form would leave something out', () => {
    expect(copiedIndexForm(index('a', 'a', { otherOptions: '{ bits: 26 }' }))).toBeUndefined();
  });
});

describe('saving', () => {
  const kindsOf = (changes: IndexChanges, indexes: MongoIndex[]) =>
    saveSteps(changes, indexes).map(({ change }) =>
      'index' in change ? `${change.kind} ${change.index}` : change.kind
    );

  it('builds new indexes before others are dropped', () => {
    const changes = after({ type: 'toggleDrop', index: 'a_1' }, on('b'));
    expect(kindsOf(changes, [index('a_1', 'a')])).toEqual(['create', 'drop a_1']);
  });

  it('drops first what has the name or the keys of a new one, and makes the new one wait for it', () => {
    const indexes = [index('a_1', 'a'), index('mine', 'x'), index('other', 'y')];
    const changes = after(
      { type: 'toggleDrop', index: 'other' },
      { type: 'toggleDrop', index: 'mine' },
      { type: 'toggleDrop', index: 'a_1' },
      on('a', 'better'),
      on('z', 'mine')
    );
    expect(kindsOf(changes, indexes)).toEqual([
      'drop mine',
      'drop a_1',
      'create',
      'create',
      'drop other'
    ]);
    const [mine, a, better, z] = saveSteps(changes, indexes);
    expect(better.after).toEqual([a.change.id]);
    expect(z.after).toEqual([mine.change.id]);
  });

  it('says what waits, and the commands that will run', () => {
    const { list } = after(
      on('a'),
      { type: 'toggleHidden', index: index('b_1', 'b', { isHidden: true }) },
      { type: 'toggleDropSearch', index: 'default' }
    );
    expect(changesSummary({ list })).toBe('3 indexes not saved: 1 new, 1 edited, 1 to drop');
    expect(list.map(change => changeCommand('my orders', change))).toEqual([
      'db.getCollection("my orders").createIndex({ a: 1 });',
      'db.getCollection("my orders").unhideIndex("b_1");',
      'db.getCollection("my orders").dropSearchIndex("default");'
    ]);
  });

  it('writes the options of a new index', () => {
    const added = after(on('at', 'ttl'));
    const { id } = added.list[0];
    const { list } = [
      { type: 'setText', field: 'expireAfter', text: '60' } as const,
      { type: 'setText', field: 'partialFilter', text: '{ status: "open" }' } as const,
      { type: 'setFlag', flag: 'isUnique', isOn: true } as const
    ].reduce((state, action) => indexChangesReducer(state, { type: 'edit', id, action }), added);
    expect(changeCommand('orders', list[0])).toBe(
      'db.getCollection("orders").createIndex({ at: 1 }, { name: "ttl", unique: true, ' +
        'expireAfterSeconds: 60, partialFilterExpression: { status: "open" } });'
    );
  });
});
