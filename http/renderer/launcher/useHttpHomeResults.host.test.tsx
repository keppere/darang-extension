// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { state, openRequestTab, startNewRequest, newConnectionOfKind, openHistoryTab, parse } =
  vi.hoisted(() => ({
    state: { documents: [] as { id: string; type: string; name: string; content: string }[] },
    openRequestTab: vi.fn(),
    startNewRequest: vi.fn(),
    newConnectionOfKind: vi.fn(),
    openHistoryTab: vi.fn(),
    parse: vi.fn()
  }));
vi.mock('@host/renderer/cloudDocuments', () => ({
  useScopedCloudDocuments: () => state.documents
}));
vi.mock('../collections/collectionTabs', () => ({ openRequestTab }));
vi.mock('../single/newRequest', () => ({ startNewRequest }));
vi.mock('@host/renderer/uiState', () => ({ newConnectionOfKind }));
vi.mock('../history/openHistoryTab', () => ({ openHistoryTab }));
vi.mock('../response/copyText', () => ({ copyText: vi.fn() }));
vi.mock('@ext/http/shared/collectionDocument', async importOriginal => {
  const original = await importOriginal<typeof CollectionDocument>();
  parse.mockImplementation(original.parseCollection);
  return { ...original, parseCollection: parse };
});

import type * as CollectionDocument from '@ext/http/shared/collectionDocument';
import { emptyCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import { addRequest, editRequest } from '@ext/http/shared/collectionEdits';
import { useHttpHomeResults } from './useHttpHomeResults';

function document(id: string, requests: [name: string, method: string, url: string][]) {
  let collection = emptyCollection();
  for (const [name, method, url] of requests) {
    collection = editRequest(addRequest(collection, { id: name, name }), name, request => ({
      ...request,
      method,
      url
    }));
  }
  const content = serializeCollection(collection);
  return { id, type: 'http-collection', name: `Collection ${id}`, content };
}

const search = (query: string) =>
  renderHook(({ query }) => useHttpHomeResults(query), {
    initialProps: { query },
    wrapper: StrictMode
  });
const titles = (hook: ReturnType<typeof search>) => hook.result.current.map(({ title }) => title);

beforeEach(() => {
  parse.mockClear();
  state.documents = [
    document('a', [
      ['List users', 'GET', '{{baseUrl}}/users'],
      ['Remove one', 'DELETE', '{{baseUrl}}/users/{{id}}']
    ]),
    document('b', [['Health', 'GET', 'https://status.test/ping']]),
    { id: 'q', type: 'query', name: 'Users', content: 'users' }
  ];
});
afterEach(cleanup);

it('reads no collection before something is typed, and each one once', async () => {
  const hook = search('');
  await act(async () => {});
  expect(parse).not.toHaveBeenCalled();
  hook.rerender({ query: 'users' });
  await waitFor(() => expect(titles(hook)).toEqual(['List users', 'Remove one']));
  hook.rerender({ query: 'delete users' });
  expect(titles(hook)).toEqual(['Remove one']);
  await waitFor(() => expect(parse).toHaveBeenCalledTimes(2));

  state.documents = [
    document('a', [['List people', 'GET', '/people']]),
    ...state.documents.slice(1)
  ];
  hook.rerender({ query: 'people' });
  await waitFor(() => expect(titles(hook)).toEqual(['List people']));
  expect(parse).toHaveBeenCalledTimes(3);
});

it('finds by URL and opens the request in its collection', async () => {
  const hook = search('status.test');
  await waitFor(() => expect(titles(hook)).toEqual(['Health']));
  const [result] = hook.result.current;
  expect(result).toMatchObject({ badge: 'GET', detail: 'Collection b / https://status.test/ping' });
  result.open();
  expect(openRequestTab).toHaveBeenCalledWith('b', 'Health');
});

it('offers a new request and the history', () => {
  const [create] = search('new req').result.current;
  expect(create.title).toBe('New API request');
  create.open();
  expect(startNewRequest).toHaveBeenCalledOnce();
  const [environment] = search('new env').result.current;
  environment.open();
  expect(newConnectionOfKind).toHaveBeenCalledWith('http');
  const [history] = search('hist').result.current;
  history.open();
  expect(openHistoryTab).toHaveBeenCalledOnce();
  expect(titles(search('n'))).not.toContain('New API request');
});
