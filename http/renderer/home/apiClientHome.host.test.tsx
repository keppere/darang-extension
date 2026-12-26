// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CloudDocument } from '@shared/types/document.types';

const { host, actions } = vi.hoisted(() => ({
  host: { documents: [] as unknown[], editConnection: vi.fn(), newConnectionOfKind: vi.fn() },
  actions: { askToRename: vi.fn(), askToDelete: vi.fn(), openRequestTab: vi.fn(), openTab: vi.fn() }
}));
vi.mock('@host/renderer/cloudDocuments', () => ({
  getHostCloudDocuments: () => host.documents,
  getScopedCloudDocuments: () => host.documents
}));
vi.mock('@host/renderer/uiState', () => ({
  hostDialogs: {},
  editSavedConnection: host.editConnection,
  newConnectionOfKind: host.newConnectionOfKind
}));
vi.mock('@host/renderer/homeResources', () => ({ workspaceMenuItems: () => [] }));
vi.mock('@host/renderer/workspaceScope', () => ({
  useInSelectedWorkspace: () => (projects: readonly { id: string }[]) =>
    projects.length === 0 || projects.some(({ id }) => id === 'here')
}));
vi.mock('@host/renderer/tabs', () => ({ openTab: actions.openTab, listTabs: () => [] }));
vi.mock('../collections/collectionActions', () => ({
  askToRename: actions.askToRename,
  askToDelete: actions.askToDelete
}));
vi.mock('../collections/collectionTabs', () => ({
  openRequestTab: actions.openRequestTab,
  REQUEST_TAB: 'http-request'
}));
vi.mock('../collections/collectionSync', () => ({}));
vi.mock('../transfer/import.store', () => ({ openImport: vi.fn() }));
vi.mock('../single/newRequest', () => ({ startNewRequest: vi.fn() }));
vi.mock('../single/moveRequest', async () => {
  const { readScratch } = await import('../request/scratch');
  const { findPlacesOfSecrets } = await import('@ext/http/shared/transfer/exportedSecrets');
  return { secretsInScratch: (id: string) => findPlacesOfSecrets(readScratch(id)!) };
});
vi.mock('../collections/collectionAutosave', () => ({}));
vi.mock('../response/copyText', () => ({ copyText: vi.fn() }));
vi.mock('../http.api', () => ({ httpApi: {} }));

import { emptyCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import {
  emptyDefaultCollection,
  newRequestItem,
  placeRequest
} from '@ext/http/shared/singleRequests';
import { useEnvironmentsStore } from '../environments.store';
import { storeScratch } from '../request/scratch';
import { apiClientHome } from './apiClientHome';

const documentOf = (id: string, content: string) =>
  ({ id, name: id, type: 'http-collection', content, updatedAt: '1' }) as CloudDocument;
const Group = apiClientHome.Group!;
const show = (search = '', isAlone = false) =>
  render(
    <StrictMode>
      <Group search={search} isAlone={isAlone} />
    </StrictMode>
  );
const tiles = () => screen.queryAllByTestId('http-home-environment');

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  const orders = newRequestItem('r', { name: 'Orders', request: { url: '/orders' } });
  host.documents = [
    documentOf('single', serializeCollection(placeRequest(emptyDefaultCollection(), orders))),
    documentOf('shop', serializeCollection(placeRequest(emptyCollection(), orders)))
  ];
  useEnvironmentsStore.setState({
    hasLoaded: true,
    environments: [
      { id: 'd', name: 'Local', baseUrl: 'http://localhost', projects: [] },
      { id: 's', name: 'Test', baseUrl: '', environment: 'staging', projects: [{ id: 'here' }] },
      { id: 'p', name: 'Live', baseUrl: 'https://x', environment: 'production', projects: [] },
      { id: 'o', name: 'Other', baseUrl: '', projects: [{ id: 'elsewhere' }] }
    ] as never
  });
});
afterEach(cleanup);

it('lists the single requests as files, and not the collection that holds them', () => {
  const { hiddenIds, entries } = apiClientHome.content(host.documents as CloudDocument[]);
  expect([...hiddenIds]).toEqual(['single']);
  expect(entries).toMatchObject([{ id: 'single/r', name: 'Orders', detail: 'GET /orders' }]);
  entries[0].open();
  expect(actions.openRequestTab).toHaveBeenCalledWith('single', 'r');
  entries[0].remove();
  expect(actions.askToDelete).toHaveBeenCalledWith('single', expect.objectContaining({ id: 'r' }));
  const move = entries[0].menu().find(({ label }) => label === 'Move to Collection');
  expect(move?.children?.flatMap(({ label }) => label ?? [])).toEqual(['shop', 'New Collection…']);
});

it('lists a request that still is on this device only', () => {
  const item = newRequestItem('old', { name: 'Old' });
  storeScratch('scratch:1', serializeCollection(placeRequest(emptyCollection(), item)));
  const old = apiClientHome.content([]).entries[0];
  expect(old).toMatchObject({ name: 'Old', detail: 'On this device only, and not moved yet' });
  const auth = { kind: 'bearer', token: 'abc' } as const;
  storeScratch(
    'scratch:1',
    serializeCollection({ ...placeRequest(emptyCollection(), item), auth })
  );
  expect(apiClientHome.content([]).entries[0].detail).toContain('holds a password or key');
  old.open();
  expect(actions.openTab).toHaveBeenCalledWith(
    'http-request',
    { collectionId: 'scratch:1', requestId: 'old' },
    { title: 'Old' }
  );
});

it('draws a request with its method, a long one shortened with the whole in its tooltip', () => {
  const item = newRequestItem('m', { name: 'M', request: { method: 'PROPPATCH' } });
  storeScratch('scratch:2', serializeCollection(placeRequest(emptyCollection(), item)));
  render(apiClientHome.content([]).entries[0].icon);
  expect(screen.getByTitle('PROPPATCH').textContent).toBe('PROPP…');
});

it('shows the environments of the workspace with their badges, and opens their dialog', () => {
  show();
  expect(tiles().map(tile => tile.textContent)).toEqual([
    'Localhttp://localhostDEV',
    'TestNo base URLSTG',
    'Livehttps://xPROD'
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Environment Live, Production' }));
  expect(host.editConnection).toHaveBeenCalledWith('p');
});

it('shows only what a search finds, and nothing when that is nothing', () => {
  show('live');
  expect(tiles()).toHaveLength(1);
  cleanup();
  show('zzz');
  expect(screen.queryByText('Environments')).toBeNull();
});

it('offers to make the first one', () => {
  useEnvironmentsStore.setState({ environments: [] });
  show();
  fireEvent.click(screen.getByRole('button', { name: 'New environment' }));
  expect(host.newConnectionOfKind).toHaveBeenCalledWith('http');
});

it('says that nothing matches a search only when nothing in the whole place does', () => {
  show('zzz', true);
  expect(screen.getByText('Nothing matches the search.')).toBeDefined();
  cleanup();
  show('zzz');
  show('live', true);
  expect(screen.queryByText('Nothing matches the search.')).toBeNull();
  expect(tiles()).toHaveLength(1);
});

it('shortens a method that does not fit into the sheet, and says it whole in the tooltip', () => {
  const item = newRequestItem('r', { name: 'CORS', request: { method: 'OPTIONS' } });
  const text = serializeCollection(placeRequest(emptyDefaultCollection(), item));
  render(<>{apiClientHome.content([documentOf('single', text)]).entries[0].icon}</>);
  expect(screen.getByTitle('OPTIONS').textContent).toBe('OPTS');
});
