import { expect, it } from 'vitest';
import type { HttpCollection } from '../collection.types';
import { emptyCollection } from '../collectionDocument';
import { addFolder, addRequest, editRequestItem } from '../collectionEdits';
import { columnNotes, countRequests, requestsInOrder } from './runPlan';
import { startProblem } from './runLimits';

function collection(): HttpCollection {
  let made = emptyCollection();
  made = addRequest(made, { id: 'last-in-list', name: 'Inner', parentId: undefined });
  made = addFolder(made, { id: 'f', name: 'Folder' });
  made = addRequest(made, { id: 'after', name: 'After' });
  made = addFolder(made, { id: 'g', name: 'Deep', parentId: 'f' });
  made = addRequest(made, { id: 'two', name: 'Two', parentId: 'f' });
  made = addRequest(made, { id: 'one', name: 'One', parentId: 'g' });
  return made;
}

it('takes the requests in the order of the tree', () => {
  const order = (folderId?: string) =>
    requestsInOrder(collection(), folderId).map(({ item, path }) => [item.id, path.join('/')]);
  expect(order()).toEqual([
    ['last-in-list', ''],
    ['one', 'Folder/Deep'],
    ['two', 'Folder'],
    ['after', '']
  ]);
  expect(order('f')).toEqual([
    ['one', 'Deep'],
    ['two', '']
  ]);
  expect(order('gone')).toEqual([]);
});

it('counts what is sent, and what can change something', () => {
  expect(countRequests(['GET', 'post', 'DELETE', 'HEAD'], 10)).toEqual({ total: 40, changing: 20 });
});

it('says which columns are not used, or do more than fill in a value', () => {
  const capturing = editRequestItem(collection(), 'one', item => ({
    ...item,
    captures: [{ id: 'c', kind: 'body', path: '$.a', variable: 'session' }]
  }));
  const notes = columnNotes(
    ['id', 'baseUrl', 'key', 'session', '$x', 'host'],
    { baseUrl: 'https://{{host}}', variables: [], secrets: [{ id: 's', name: 'key' }] },
    capturing
  );
  expect(notes).toHaveLength(5);
  expect(notes[4]).toContain('part of the base URL');
  expect(notes[1]).toContain('is a secret');
  expect(notes[2]).toContain('not the value captured');
});

it.each([
  [0, 1, 0, 'at least one'],
  [1, 0, 0, 'how many times'],
  [1, 1.5, 0, 'how many times'],
  [1, NaN, 0, 'how many times'],
  [50, 10_000, 0, '500,000 requests'],
  [1, 1, -1, 'pause'],
  [1, 1, NaN, 'pause'],
  [50, 1000, 0, undefined]
])('checks a run of %d requests, %d times, with a pause of %d', (count, times, pauseMs, text) => {
  const requests = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    name: '',
    path: [],
    request: { method: 'GET', url: '', params: [], headers: [] }
  }));
  const options = { iterations: times, pauseMs, stopsAtFailure: false, failsOnErrorStatus: false };
  const problem = startProblem({ requests, options }, times);
  if (text === undefined) expect(problem).toBeUndefined();
  else expect(problem).toContain(text);
});

it('ends on folders that are in each other', () => {
  const ring = collection();
  const items = ring.items.map(item => (item.id === 'f' ? { ...item, parentId: 'g' } : item));
  const names = requestsInOrder({ ...ring, items }, 'f').map(({ item }) => item.id);
  expect(names.sort()).toEqual(['one', 'two']);
});
