import { describe, expect, it } from 'vitest';
import {
  collectionFormReducer,
  EMPTY_COLLECTION_FORM,
  readCollectionForm,
  type CollectionForm
} from './collectionForm';

const formOf = (values: Partial<CollectionForm>): CollectionForm => ({
  ...EMPTY_COLLECTION_FORM,
  name: 'new',
  ...values
});

describe('the New Collection form', () => {
  it('keeps what was typed when the kind changes', () => {
    const named = collectionFormReducer(EMPTY_COLLECTION_FORM, {
      type: 'setText',
      field: 'name',
      text: 'logs'
    });
    expect(collectionFormReducer(named, { type: 'setKind', kind: 'capped' })).toMatchObject({
      name: 'logs',
      kind: 'capped'
    });
  });

  it.each<[string, Partial<CollectionForm>, object]>([
    ['a plain collection, whatever the other kinds hold', { sizeMb: 'x' }, { kind: 'plain' }],
    ['a capped one', { kind: 'capped', sizeMb: '2' }, { kind: 'capped', sizeBytes: 2_097_152 }],
    [
      'a time series',
      { kind: 'timeseries', timeField: ' at ', metaField: 'sensor', granularity: 'hours' },
      { kind: 'timeseries', timeField: 'at', metaField: 'sensor', granularity: 'hours' }
    ],
    [
      'a view',
      { kind: 'view', source: 'orders', pipeline: '[{ $match: { n: 1 } }]' },
      { kind: 'view', source: 'orders', pipelineEjson: '[{"$match":{"n":{"$numberInt":"1"}}}]' }
    ],
    [
      'a view of everything',
      { kind: 'view', source: 'orders' },
      { kind: 'view', source: 'orders', pipelineEjson: '[]' }
    ]
  ])('describes %s', (_what, values, definition) => {
    expect(readCollectionForm(formOf(values))).toEqual({ ok: true, collection: 'new', definition });
  });

  it.each<[string, Partial<CollectionForm>, string]>([
    ['no name', { name: ' ' }, 'name'],
    ['a name of the server', { name: 'system.users' }, 'name'],
    ['a dollar in the name', { name: 'a$b' }, 'name'],
    ['a capped one without a size', { kind: 'capped' }, 'sizeMb'],
    ['a count of 0', { kind: 'capped', sizeMb: '1', maxDocuments: '0' }, 'maxDocuments'],
    ['a time series without a date', { kind: 'timeseries' }, 'timeField'],
    ['one field for both', { kind: 'timeseries', timeField: 'a', metaField: 'a' }, 'metaField'],
    ['a view of nothing', { kind: 'view' }, 'source'],
    ['one stage', { kind: 'view', source: 'a', pipeline: '{ $match: {} }' }, 'pipeline'],
    ['a stage that writes', { kind: 'view', source: 'a', pipeline: '[{ $out: "b" }]' }, 'pipeline'],
    [
      'a pipeline that closes the brackets around it',
      { kind: 'view', source: 'a', pipeline: '[] }, { $out: "b"' },
      'pipeline'
    ],
    [
      'JavaScript in a nested pipeline',
      {
        kind: 'view',
        source: 'a',
        pipeline: '[{ $unionWith: { coll: "b", pipeline: [{ $match: { $where: "1" } }] } }]'
      },
      'pipeline'
    ]
  ])('refuses %s', (_what, values, field) => {
    const result = readCollectionForm(formOf(values));
    expect(result.ok ? [] : Object.keys(result.problems)).toEqual([field]);
  });
});
