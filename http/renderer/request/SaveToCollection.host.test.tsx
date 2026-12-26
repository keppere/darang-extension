// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { stored, moveRequestTo, moveRequestToNew } = vi.hoisted(() => ({
  stored: { documents: [] as { id: string; name: string; type: string; content: string }[] },
  moveRequestTo: vi.fn(),
  moveRequestToNew: vi.fn()
}));
vi.mock('@host/renderer/cloudDocuments', () => ({
  useScopedCloudDocuments: () => stored.documents
}));
vi.mock('../single/moveRequest', () => ({ moveRequestTo, moveRequestToNew }));

import { SaveToCollection } from './SaveToCollection';

const requestRef = { collectionId: 'default', requestId: 'r1' };
const collection = (id: string, name: string) => ({
  id,
  name,
  type: 'http-collection',
  content: '{}'
});

beforeEach(() => {
  vi.clearAllMocks();
  stored.documents = [];
});
afterEach(cleanup);

it('says what it is for before anything is chosen', () => {
  render(<SaveToCollection requestRef={requestRef} />);
  expect(screen.getByLabelText('Save to a collection').textContent).toContain(
    'Save to a collection…'
  );
});

it('moves the request once, also when the new collection joins the list meanwhile', async () => {
  const { rerender } = render(<SaveToCollection requestRef={requestRef} />);
  // From its first focus on, the box keeps its options mounted while the list is closed.
  fireEvent.focus(screen.getByLabelText('Save to a collection'));
  fireEvent.click(screen.getByLabelText('Save to a collection'));
  fireEvent.click(await screen.findByRole('option', { name: /^New collection/ }));
  stored.documents = [collection('made', 'Shop')];
  rerender(<SaveToCollection requestRef={requestRef} />);
  expect(await screen.findByRole('option', { name: 'Shop', hidden: true })).toBeDefined();
  expect(moveRequestToNew).toHaveBeenCalledOnce();
  expect(moveRequestTo).not.toHaveBeenCalled();
});

it('tells its command from a collection with the name that is offered', async () => {
  stored.documents = [collection('c', 'New collection')];
  render(<SaveToCollection requestRef={requestRef} />);
  fireEvent.click(screen.getByLabelText('Save to a collection'));
  const command = await screen.findByRole('option', { name: 'New collection…' });
  // The command is set apart, below the collections.
  expect(screen.getByRole('separator').nextElementSibling).toBe(command);
  fireEvent.click(screen.getByRole('option', { name: 'New collection' }));
  expect(moveRequestTo).toHaveBeenCalledWith(requestRef, 'c');
});
