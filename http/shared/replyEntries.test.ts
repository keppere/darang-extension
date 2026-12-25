import { describe, expect, it } from 'vitest';
import { parseCollection, serializeCollection } from './collectionDocument';
import { editRequest } from './collectionEdits';
import type { HttpCollection } from './collection.types';
import { readCaptures, readChecks, readExamples } from './replyEntries';

const documentWith = (item: object, more: object = {}): string =>
  JSON.stringify({
    type: 'http-collection',
    version: 1,
    variables: [],
    items: [
      {
        kind: 'request',
        id: 'r',
        name: 'R',
        request: { method: 'GET', url: 'https://a.test', params: [], headers: [] },
        ...item
      }
    ],
    ...more
  });
function read(content: string): HttpCollection {
  const parsed = parseCollection(content);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.collection;
}
/** Opened, changed and saved by this version. */
const edited = (content: string) =>
  JSON.parse(
    serializeCollection(
      editRequest(read(content), 'r', request => ({ ...request, url: 'https://b.test' }))
    )
  ).items[0];

describe('checks, captured values and examples in a document', () => {
  it('adds nothing to a document from before they existed', () => {
    const item = edited(documentWith({}));
    expect(Object.keys(item)).toEqual(['kind', 'id', 'name', 'request']);
  });

  it('keeps what a later version added, wherever it is', () => {
    const later = {
      checks: [
        { id: 'a', kind: 'cookie', name: 'sid', operator: 'exists' },
        { id: 'b', kind: 'status', operator: 'not-one-of', expected: '500' },
        { id: 'c', kind: 'time', expected: '100', note: 'why' }
      ],
      captures: [{ id: 'd', kind: 'cookie', variable: 'sid', name: 'sid' }],
      examples: [{ id: 'e', name: 'OK', status: 200, statusText: '', headers: [], tookMs: 12 }],
      mocks: [{ id: 'f' }]
    };
    expect(edited(documentWith(later))).toMatchObject(later);
  });

  it('gives every entry an id of its own, the same one on every device', () => {
    const twice = [
      { id: 'a', kind: 'time', expected: '1' },
      { id: 'a', kind: 'time', expected: '2' },
      { kind: 'odd' }
    ];
    for (const readEntries of [readChecks, readCaptures, readExamples]) {
      const ids = readEntries(twice).map(({ id }) => id);
      expect(new Set(ids).size).toBe(3);
      expect(readEntries(twice).map(({ id }) => id)).toEqual(ids);
    }
    const saved = serializeCollection(read(documentWith({ checks: twice })));
    expect(serializeCollection(read(saved))).toBe(saved);
  });

  it('reads anything without throwing', () => {
    for (const junk of [
      null,
      1,
      'x',
      {},
      [1, null, []],
      [{ headers: 4, body: 5, status: '200' }]
    ]) {
      expect(() => [readChecks(junk), readCaptures(junk), readExamples(junk)]).not.toThrow();
    }
    expect(readExamples([{ status: 1e9, body: {}, isCut: 'yes' }])).toMatchObject([
      { name: 'Untitled', status: 0, statusText: '', headers: [], body: undefined }
    ]);
    expect(readChecks([{ kind: 'header', operator: 'exists' }])).toMatchObject([
      { name: '', expected: '' }
    ]);
  });
});
