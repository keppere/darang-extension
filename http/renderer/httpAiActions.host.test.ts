// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { documents, openHostCloudDocumentTab, openRequestTab, openNewRequest, addRequestTo } =
  vi.hoisted(() => ({
    documents: [] as { id: string; type: string; name: string; content: string }[],
    openHostCloudDocumentTab: vi.fn(),
    openRequestTab: vi.fn(),
    openNewRequest: vi.fn(async () => ({ collectionId: 'single', requestId: 'r' })),
    addRequestTo: vi.fn(async (collectionId: string) => ({ collectionId, requestId: 'r' }))
  }));
vi.mock('@host/renderer/cloudDocuments', () => ({
  getScopedCloudDocuments: () => documents,
  openHostCloudDocumentTab
}));
vi.mock('@host/renderer/workspaceScope', () => ({
  isInSelectedWorkspace: (projects: unknown[]) => projects.length === 0
}));
vi.mock('./collections/collectionTabs', () => ({
  openRequestTab,
  REQUEST_TAB: 'http-request'
}));
vi.mock('./single/newRequest', () => ({ openNewRequest, addRequestTo }));
vi.mock('./http.api', () => ({ httpApi: {} }));

import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { chooseEnvironment, getCollectionView } from './collections/collectionViews.store';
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
  it('opens a request in no collection, with its notes and environment', async () => {
    const result = await runDraftHttpRequest({
      ...DRAFT,
      method: 'post',
      headers: [{ name: 'Authorization', value: 'Bearer {{token}}' }],
      body: '{"name":"Ann"}',
      notes: 'Adds a user.',
      environmentId: 'e1'
    });
    expect(result).toEqual({ collectionId: 'single', requestId: 'r' });
    expect(openNewRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'New user',
        environmentId: 'e1',
        docs: { markdown: 'Adds a user.' },
        request: expect.objectContaining({
          method: 'POST',
          url: '{{baseUrl}}/users',
          headers: [expect.objectContaining({ name: 'Authorization', value: 'Bearer {{token}}' })],
          body: { kind: 'json', text: '{"name":"Ann"}' }
        })
      })
    );
    expect(addRequestTo).not.toHaveBeenCalled();
  });

  it('adds it to a collection, whose environment it does not change', async () => {
    chooseEnvironment('c1', undefined);
    const result = await runDraftHttpRequest({ ...DRAFT, collectionId: 'c1', environmentId: 'e1' });
    expect(result).toEqual({ collectionId: 'c1', requestId: 'r' });
    expect(addRequestTo).toHaveBeenCalledWith('c1', expect.objectContaining({ name: 'New user' }));
    expect(getCollectionView('c1').environmentId).toBe('e1');
    chooseEnvironment('c1', 'other');
    await runDraftHttpRequest({ ...DRAFT, collectionId: 'c1', environmentId: 'e1' });
    expect(getCollectionView('c1').environmentId).toBe('other');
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
    expect(openNewRequest).not.toHaveBeenCalled();
    expect(addRequestTo).not.toHaveBeenCalled();
  });
});

describe('open_http_request', () => {
  it('opens a collection, or one of its requests', () => {
    runOpenHttpRequest({ type: 'open_http_request', collectionId: 'c1' });
    expect(openHostCloudDocumentTab).toHaveBeenCalledWith('c1', 'Shop', 'http-collection', 'text');
    runOpenHttpRequest({ type: 'open_http_request', collectionId: 'c1', requestId: 'r1' });
    expect(openRequestTab).toHaveBeenCalledWith('c1', 'r1');
    expect(() => runOpenHttpRequest({ type: 'open_http_request', collectionId: 'no' })).toThrow(
      'not found'
    );
  });
});
