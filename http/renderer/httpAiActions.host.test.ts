// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { documents, openHostCloudDocumentTab, openTab, showInCollection, saveScratchTo } =
  vi.hoisted(() => ({
    documents: [] as { id: string; type: string; name: string; content: string }[],
    openHostCloudDocumentTab: vi.fn(),
    openTab: vi.fn(),
    showInCollection: vi.fn(),
    saveScratchTo: vi.fn(async () => undefined)
  }));
vi.mock('@host/renderer/cloudDocuments', () => ({
  getScopedCloudDocuments: () => documents,
  openHostCloudDocumentTab
}));
vi.mock('@host/renderer/workspaceScope', () => ({
  isInSelectedWorkspace: (projects: unknown[]) => projects.length === 0
}));
vi.mock('@host/renderer/tabs', () => ({ openTab }));
vi.mock('./collections/collectionTabs', () => ({
  showInCollection,
  REQUEST_TAB: 'http-request'
}));
vi.mock('./request/saveScratch', () => ({ saveScratchTo }));
vi.mock('./http.api', () => ({ httpApi: {} }));

import { findRequest } from '@ext/http/shared/collectionEdits';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { getOpenCollection } from './collections/collections.store';
import { getCollectionView } from './collections/collectionViews.store';
import { useEnvironmentsStore } from './environments.store';
import { runDraftHttpRequest, runOpenHttpRequest } from './httpAiActions';

const DRAFT = { type: 'draft_http_request', name: 'New user', url: '{{baseUrl}}/users' } as const;

beforeEach(() => {
  vi.clearAllMocks();
  documents.splice(0, documents.length, {
    id: 'c1',
    type: 'http-collection',
    name: 'Shop',
    content: 'text'
  });
  useEnvironmentsStore.setState({
    environments: [
      { id: 'e1', projects: [] },
      { id: 'e2', projects: [{ id: 'p', name: 'Other' }] }
    ] as unknown as HttpEnvironmentSummary[]
  });
});

describe('draft_http_request', () => {
  it('opens a request that is saved nowhere, with its notes and environment', async () => {
    const { requestId } = (await runDraftHttpRequest({
      ...DRAFT,
      method: 'post',
      headers: [{ name: 'Authorization', value: 'Bearer {{token}}' }],
      body: '{"name":"Ann"}',
      notes: 'Adds a user.',
      environmentId: 'e1'
    })) as { requestId: string };
    const { collectionId } = openTab.mock.lastCall?.[1] as { collectionId: string };
    const collection = getOpenCollection(collectionId)?.collection;
    expect(collection && findRequest(collection, requestId)).toMatchObject({
      name: 'New user',
      docs: { markdown: 'Adds a user.' },
      request: {
        method: 'POST',
        url: '{{baseUrl}}/users',
        headers: [{ name: 'Authorization', value: 'Bearer {{token}}' }],
        body: { kind: 'json', text: '{"name":"Ann"}' }
      }
    });
    expect(getCollectionView(collectionId).environmentId).toBe('e1');
    expect(saveScratchTo).not.toHaveBeenCalled();
  });

  it('adds it to a collection', async () => {
    const result = await runDraftHttpRequest({ ...DRAFT, collectionId: 'c1' });
    expect(result).toMatchObject({ collectionId: 'c1' });
    expect(saveScratchTo).toHaveBeenCalledWith(expect.anything(), 'c1');
  });

  it.each([
    [{ headers: [{ name: 'Authorization', value: 'Bearer abc123' }] }, 'token'],
    [{ url: 'https://a.test/?api_key=abc123' }, 'token'],
    [{ body: '{"password":"hunter2"}' }, 'token'],
    [{ notes: 'Use ghp_123456789012345678901234567890123456' }, 'token'],
    [{ body: `{"password":"hunter2","text":"${'x'.repeat(200_000)}"}` }, 'token'],
    [{ collectionId: 'gone' }, '"gone" was not found'],
    [{ environmentId: 'e2' }, '"e2" was not found']
  ])('opens nothing for %o', async (change, message) => {
    await expect(runDraftHttpRequest({ ...DRAFT, ...change })).rejects.toThrow(message);
    expect(openTab).not.toHaveBeenCalled();
  });
});

describe('open_http_request', () => {
  it('opens a collection, or one of its requests', () => {
    runOpenHttpRequest({ type: 'open_http_request', collectionId: 'c1' });
    expect(openHostCloudDocumentTab).toHaveBeenCalledWith('c1', 'Shop', 'http-collection', 'text');
    runOpenHttpRequest({ type: 'open_http_request', collectionId: 'c1', requestId: 'r1' });
    expect(showInCollection).toHaveBeenCalledWith('c1', 'r1');
    expect(() => runOpenHttpRequest({ type: 'open_http_request', collectionId: 'no' })).toThrow(
      'not found'
    );
  });
});
