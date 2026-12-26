// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MenuItem } from '@host/renderer/ui';

const { editConnection, newConnectionOfKind } = vi.hoisted(() => ({
  editConnection: vi.fn(),
  newConnectionOfKind: vi.fn()
}));
vi.mock('@renderer/bridge/api', () => ({
  api: { sync: { loadTabs: () => Promise.resolve(null) } },
  invoke: (answer: unknown) => Promise.resolve(answer)
}));
vi.mock('@host/renderer/uiState', async importOriginal => ({
  ...(await importOriginal<object>()),
  editSavedConnection: editConnection,
  newConnectionOfKind
}));

import type { CloudDocument } from '@shared/types/document.types';
import { resetDocuments, setStoredDocuments } from '@host/renderer/testing/documents';
import { emptyCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import {
  emptyDefaultCollection,
  newRequestItem,
  placeRequest
} from '@ext/http/shared/singleRequests';
import { collectionMenu } from '../collections/collectionMenu';
import { EnvironmentPicker } from '../collections/EnvironmentPicker';
import { chooseEnvironment, getCollectionView } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { collectionSidebarSection } from '../sidebar/collectionSidebarSection';

const item = newRequestItem('r', { name: 'Orders' });
const documentOf = (id: string, content: string) =>
  ({
    id,
    userId: 'u',
    name: id,
    type: 'http-collection',
    content,
    updatedAt: '1'
  }) as CloudDocument;
const labels = (items: MenuItem[] = []) => items.flatMap(({ label }) => label ?? []);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetDocuments();
  setStoredDocuments([
    documentOf('single', serializeCollection(placeRequest(emptyDefaultCollection(), item))),
    documentOf('shop', serializeCollection(placeRequest(emptyCollection(), item)))
  ]);
});
afterEach(cleanup);

it('neither renames, deletes nor hands on the collection of the single requests', () => {
  const { menuItems } = collectionSidebarSection;
  expect(labels(menuItems?.('single'))).toEqual(['History', 'Collection Settings', 'Import…']);
  expect(labels(menuItems?.('shop'))).toEqual(
    expect.arrayContaining(['Export Collection…', 'Rename Collection', 'Delete Collection'])
  );
});

it('moves only a single request to a collection', () => {
  expect(labels(collectionMenu('single', item))).toContain('Move to Collection');
  expect(labels(collectionMenu('shop', item))).not.toContain('Move to Collection');
});

it('makes and edits an environment from its picker, and chooses only the one that is saved', () => {
  useEnvironmentsStore.setState({
    hasLoaded: true,
    environments: [{ id: 'e1', name: 'Staging', projects: [] }] as never
  });
  chooseEnvironment('shop', 'e1');
  render(
    <StrictMode>
      <EnvironmentPicker collectionId="shop" />
    </StrictMode>
  );
  const pick = (name: string) => {
    fireEvent.click(screen.getByTestId('http-environment-picker'));
    const choice = screen.getByRole('option', { name });
    fireEvent.pointerDown(choice);
    fireEvent.pointerUp(choice);
    fireEvent.click(choice);
  };
  pick('New environment…');
  // Nothing changes until it is saved.
  expect(getCollectionView('shop').environmentId).toBe('e1');
  const [kind, , onSaved] = newConnectionOfKind.mock.lastCall ?? [];
  expect(kind).toBe('http');
  fireEvent.click(screen.getByTestId('http-environment-picker'));
  fireEvent.click(screen.getByRole('button', { name: 'Edit Staging' }));
  expect(editConnection).toHaveBeenCalledWith('e1');
  expect(getCollectionView('shop').environmentId).toBe('e1');
  act(() => onSaved('e2'));
  expect(getCollectionView('shop').environmentId).toBe('e2');
});
