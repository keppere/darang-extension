import { afterEach, expect, it } from 'vitest';
import { emptyCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import { addRequest } from '@ext/http/shared/collectionEdits';
import { indexRequests, requestIndex } from './requestIndex';

const document = (id: string) => ({
  id,
  content: serializeCollection(addRequest(emptyCollection(), { id: 'r', name: id }))
});
const indexed = () => [...requestIndex().keys()];

afterEach(() => indexRequests([]));

it('lets go of collections that are gone, also when nothing else changed', async () => {
  await indexRequests([document('a'), document('b')]);
  expect(indexed()).toEqual(['a', 'b']);
  await indexRequests([document('a')]);
  expect(indexed()).toEqual(['a']);
  await indexRequests([]);
  expect(indexed()).toEqual([]);
});
