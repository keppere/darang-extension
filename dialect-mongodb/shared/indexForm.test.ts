import { describe, expect, it } from 'vitest';
import {
  EMPTY_INDEX_FORM,
  indexFormReducer,
  readIndexForm,
  startIndexForm,
  type IndexForm,
  type IndexFormAction
} from './indexForm';
import { defaultIndexName, indexNameProtection, readIndexDescription } from './indexOps';
import { readObjectText } from './mongoFilterText';

const after = (...actions: IndexFormAction[]): IndexForm =>
  actions.reduce(indexFormReducer, EMPTY_INDEX_FORM);

const onField = (field: string): IndexFormAction => ({ type: 'setField', id: 0, field });
const text = (
  field: 'name' | 'expireAfter' | 'partialFilter' | 'collation',
  value: string
): IndexFormAction => ({ type: 'setText', field, text: value });

const problemsOf = (form: IndexForm) => {
  const result = readIndexForm(form);
  return result.ok ? {} : result.problems;
};

describe('the New Index form', () => {
  it('makes a request of what was filled in, and leaves out the rest', () => {
    expect(readIndexForm(after(onField(' n ')))).toEqual({
      ok: true,
      request: {
        keys: [{ field: 'n', kind: 'asc' }],
        isUnique: false,
        isSparse: false,
        isHidden: false
      }
    });
    const full = after(
      onField('at'),
      { type: 'setKind', id: 0, kind: 'desc' },
      { type: 'setFlag', flag: 'isUnique', isOn: true },
      text('name', 'recent'),
      text('expireAfter', '3600'),
      text('partialFilter', '{ status: "open" }'),
      text('collation', '{ locale: "en" }')
    );
    expect(readIndexForm(full)).toMatchObject({
      request: {
        keys: [{ field: 'at', kind: 'desc' }],
        isUnique: true,
        name: 'recent',
        expireAfterSeconds: 3600,
        partialFilterEjson: '{"status":"open"}',
        collationEjson: '{"locale":"en"}'
      }
    });
  });

  it('adds and removes keys, but keeps one', () => {
    const two = after(onField('a'), { type: 'addKey' }, { type: 'setField', id: 1, field: 'b' });
    expect(two.keys.map(({ field }) => field)).toEqual(['a', 'b']);
    const one = indexFormReducer(two, { type: 'removeKey', id: 0 });
    expect(one.keys.map(({ field }) => field)).toEqual(['b']);
    expect(indexFormReducer(one, { type: 'removeKey', id: 1 })).toBe(one);
  });

  it.each([
    ['a key without a field', after(), 'keys'],
    [
      'a field twice',
      after(onField('a'), { type: 'addKey' }, { type: 'setField', id: 1, field: 'a' }),
      'keys'
    ],
    ['a time that is no number', after(onField('a'), text('expireAfter', '1h')), 'expireAfter'],
    [
      'a time to live on two fields',
      after(
        onField('a'),
        { type: 'addKey' },
        { type: 'setField', id: 1, field: 'b' },
        text('expireAfter', '60')
      ),
      'expireAfter'
    ],
    [
      'a filter that is cut off',
      after(onField('a'), text('partialFilter', '{ a: ')),
      'partialFilter'
    ],
    [
      'a filter that runs JavaScript',
      after(onField('a'), text('partialFilter', '{ $where: "1" }')),
      'partialFilter'
    ],
    ['a collation that is no object', after(onField('a'), text('collation', '"en"')), 'collation']
  ])('refuses %s', (_what, form, field) => {
    expect(Object.keys(problemsOf(form))).toEqual([field]);
  });
});

describe('index descriptions', () => {
  const described = (description: string) => {
    const result = readObjectText(description);
    if (!result.ok || !result.object) throw new Error('Not an object');
    return readIndexDescription(result.object);
  };

  it('protects the index on _id and the one a clustered collection is ordered by', () => {
    expect(described('{ v: 2, key: { _id: 1 }, name: "_id_" }').protection).toBeDefined();
    const clustered = '{ v: 2, key: { _id: 1 }, name: "own", unique: true, clustered: true }';
    expect(described(clustered)).toMatchObject({ isUnique: true });
    expect(described(clustered).protection).toBeDefined();
    expect(described('{ v: 2, key: { a: 1 }, name: "a_1" }').protection).toBeUndefined();
  });

  it('names the fields of a text index, and shows the options with no place of their own', () => {
    const index = described(
      '{ v: 2, key: { a: 1, _fts: "text", _ftsx: 1 }, name: "t", weights: { title: 1 }, ' +
        'default_language: "english", sparse: 1 }'
    );
    expect(index.keys).toEqual([
      { field: 'a', direction: '1' },
      { field: 'title', direction: 'text' }
    ]);
    expect(index.isSparse).toBe(true);
    expect(index.otherOptions).toContain('default_language: "english"');
  });

  it('names an index as the server does', () => {
    const keys = [
      { field: 'a', kind: 'asc' },
      { field: 'b.c', kind: 'desc' },
      { field: 'd', kind: '2dsphere' }
    ] as const;
    expect(defaultIndexName(keys)).toBe('a_1_b.c_-1_d_2dsphere');
  });
});

it('starts filled in, and goes on from there', () => {
  expect(startIndexForm(undefined)).toBe(EMPTY_INDEX_FORM);
  const start = startIndexForm({
    keys: [
      { field: 'status', kind: 'asc' },
      { field: 'at', kind: 'desc' }
    ],
    collation: '{ locale: "en" }'
  });
  const added = indexFormReducer(start, { type: 'addKey' });
  expect(new Set(added.keys.map(({ id }) => id)).size).toBe(3);
  const result = readIndexForm(start);
  expect(result).toMatchObject({
    ok: true,
    request: {
      keys: [
        { field: 'status', kind: 'asc' },
        { field: 'at', kind: 'desc' }
      ],
      collationEjson: '{"locale":"en"}'
    }
  });
});

it('protects the index on _id, and the name that means every index', () => {
  expect(indexNameProtection('_id_')).toBeDefined();
  expect(indexNameProtection('*')).toBeDefined();
  expect(indexNameProtection('name_1')).toBeUndefined();
});
