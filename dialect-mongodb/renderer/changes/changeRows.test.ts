import { describe, expect, it } from 'vitest';
import type { MongoChange } from '@ext/dialect-mongodb/shared/changes';
import { changeKey, changeRows, changeSummary } from './changeRows';

const at = 0;
const UPDATE: MongoChange = {
  operation: 'update',
  at,
  keyEjson: '{"_id":{"$numberInt":"7"}}',
  updateEjson:
    '{"updatedFields":{"n":{"$numberInt":"2"}},"removedFields":["old"],"truncatedArrays":[{"field":"tags","newSize":{"$numberInt":"3"}}]}',
  documentEjson: '{"_id":{"$numberInt":"7"},"n":{"$numberInt":"2"}}',
  beforeEjson: '{"_id":{"$numberInt":"7"},"n":{"$numberInt":"1"}}'
};

describe('one line about a change', () => {
  it('names the fields of an update and shows an inserted document', () => {
    expect(changeSummary(UPDATE)).toBe('n, tags.length, old removed');
    const documentEjson = '{"_id":"a","n":{"$numberInt":"1"}}';
    expect(changeSummary({ operation: 'insert', at, documentEjson })).toBe('{ _id: "a", n: 1 }');
    expect(changeSummary({ operation: 'rename', at, renamedTo: 'b' })).toBe('now named b');
    expect(changeSummary({ operation: 'delete', at })).toBe('');
  });

  it('shows _id alone, or the whole key of a sharded collection', () => {
    expect(changeKey(UPDATE)).toBe('7');
    expect(changeKey({ operation: 'delete', at, keyEjson: '{"region":"eu","_id":"a"}' })).toBe(
      '{ region: "eu", _id: "a" }'
    );
    expect(changeKey({ operation: 'drop', at })).toBe('');
  });
});

describe('an open change', () => {
  const rowsOf = (change: MongoChange) =>
    changeRows([{ id: 1, change, textLength: 0 }], new Set([1]), () => true);
  const titles = (change: MongoChange) =>
    rowsOf(change).flatMap(row => (row.kind === 'title' ? [row.text] : []));

  it('has what changed, the document before and after, each row with an id of its own', () => {
    expect(titles(UPDATE)).toEqual([
      'Changed fields',
      'Removed fields: old',
      'Before',
      'Document, as it was read after the change'
    ]);
    const ids = rowsOf(UPDATE).map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('says what is missing', () => {
    expect(titles({ operation: 'insert', at, tooLarge: ['document'] })).toEqual([
      'The document is too large to show'
    ]);
    expect(titles({ operation: 'delete', at })).toEqual(['The server sent nothing more about it']);
  });

  it('is one row while it is closed', () => {
    expect(
      changeRows([{ id: 1, change: UPDATE, textLength: 0 }], new Set(), () => true)
    ).toHaveLength(1);
  });
});
