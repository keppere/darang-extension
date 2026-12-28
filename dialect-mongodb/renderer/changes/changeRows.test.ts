import { describe, expect, it } from 'vitest';
import type { MongoChange } from '@ext/dialect-mongodb/shared/changes';
import { changeCells, detailRows } from './changeRows';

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

describe('the cells of a change', () => {
  it('say what an update set and removed, and the document of an insert', () => {
    expect(changeCells(UPDATE)).toEqual({
      key: '7',
      changed: '{ n: 2, "tags.length": 3 }, old removed',
      document: '{ _id: 7, n: 2 }'
    });
    const documentEjson = '{"_id":"a","n":{"$numberInt":"1"}}';
    expect(changeCells({ operation: 'insert', at, documentEjson })).toEqual({
      key: '',
      changed: '',
      document: '{ _id: "a", n: 1 }'
    });
    expect(changeCells({ operation: 'rename', at, renamedTo: 'b' }).changed).toBe('now named b');
  });

  it('show _id alone, or the whole key of a sharded collection', () => {
    const keyEjson = '{"region":"eu","_id":"a"}';
    expect(changeCells({ operation: 'delete', at, keyEjson }).key).toBe(
      '{ region: "eu", _id: "a" }'
    );
  });
});

describe('the details of a change', () => {
  const rowsOf = (change: MongoChange) => detailRows({ id: 1, change, textLength: 0 }, () => true);
  const titles = (change: MongoChange) =>
    rowsOf(change).flatMap(row => (row.kind === 'title' ? [row.text] : []));

  it('have what changed and each field before and after, each row with an id of its own', () => {
    expect(titles(UPDATE)).toEqual([
      'Changed fields',
      'Removed fields: old',
      'Before, and after as it was read after the change'
    ]);
    const rows = rowsOf(UPDATE);
    expect(new Set(rows.map(({ id }) => id)).size).toBe(rows.length);
    const fields = rows.flatMap(row => (row.kind === 'field' ? [[row.name, row.isChanged]] : []));
    expect(fields).toEqual([
      ['_id', false],
      ['n', true]
    ]);
  });

  it('have the document alone where the server sent no other', () => {
    expect(titles({ ...UPDATE, beforeEjson: undefined })).toContain(
      'Document, as it was read after the change'
    );
    expect(titles({ operation: 'delete', at, beforeEjson: UPDATE.beforeEjson })).toEqual([
      'Before'
    ]);
  });

  it('say what is missing', () => {
    expect(titles({ operation: 'insert', at, tooLarge: ['document'] })).toEqual([
      'The document is too large to show'
    ]);
    expect(titles({ operation: 'delete', at })).toEqual(['The server sent nothing more about it']);
  });
});
