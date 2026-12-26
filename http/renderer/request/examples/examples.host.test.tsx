// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { api, alert, prompt, confirm } = vi.hoisted(() => ({
  alert: vi.fn(async (_options: { message: string }) => undefined),
  prompt: vi.fn<(options: object) => Promise<string | null>>(),
  confirm: vi.fn(async () => true),
  api: { readBody: vi.fn() }
}));
vi.mock('@ext/http/renderer/http.api', () => ({ httpApi: api }));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { alert, prompt, confirm } }));

import {
  editCollection,
  showCollection,
  useCollectionsStore
} from '@ext/http/renderer/collections/collections.store';
import { emptyCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import { addRequest, findRequest } from '@ext/http/shared/collectionEdits';
import type { HttpReply } from '@ext/http/shared/send.types';
import { ExamplesSection } from './ExamplesSection';
import { SaveExampleButton } from './SaveExampleButton';

const REF = { collectionId: 'c', requestId: 'r' };
const TEXT = '{"access_token":"tok-secret","id":7}';
const reply = (body: Partial<HttpReply['body']> = {}): HttpReply => ({
  replyId: 'x',
  status: 200,
  statusText: 'OK',
  httpVersion: '1.1',
  headers: [
    { name: 'Content-Type', value: 'application/json' },
    { name: 'Set-Cookie', value: 'sid=1' }
  ],
  hops: [],
  timings: { total: 1 },
  body: { size: TEXT.length, isText: true, ...body }
});

function Pane({ shown }: { shown: HttpReply }) {
  const item = useCollectionsStore(s => findRequest(s.open.c.collection, 'r'));
  return (
    <>
      <SaveExampleButton requestRef={REF} reply={shown} />
      <ExamplesSection requestRef={REF} examples={item?.examples ?? []} />
    </>
  );
}
const show = (shown = reply()) =>
  render(
    <StrictMode>
      <Pane shown={shown} />
    </StrictMode>
  );
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  const collection = addRequest(emptyCollection(), { id: 'r', name: 'R' });
  const content = serializeCollection(collection);
  showCollection('c', {
    name: 'C',
    collection,
    saved: collection,
    baseText: content,
    stored: { updatedAt: '1', content },
    replaced: []
  });
  alert.mockClear();
  prompt.mockReset().mockResolvedValue('Found');
  api.readBody.mockReset().mockResolvedValue({ text: TEXT, start: 0, end: TEXT.length });
});
afterEach(cleanup);

it('saves a reply without its credentials, then opens, renames and deletes it', async () => {
  show();
  press('Save as example');
  await screen.findByTestId('http-example');
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ promptDefaultValue: '200 OK' }));
  expect(alert).not.toHaveBeenCalled();
  press('Found');
  expect(screen.getByTestId('http-example-body').textContent).toBe(
    '{"access_token":"••••","id":7}'
  );
  expect(screen.getByTestId('http-example-details').textContent).not.toContain('Set-Cookie');
  prompt.mockResolvedValue('Better name');
  press('Rename Found');
  await screen.findByText('Better name');
  press('Delete Better name');
  await waitFor(() => expect(screen.queryByTestId('http-example')).toBeNull());
});

it('masks a password typed into the sign-in the request takes from its collection', async () => {
  const text = '{"echo":"Basic for ada with hunter2-abc"}';
  api.readBody.mockResolvedValue({ text, start: 0, end: text.length });
  editCollection('c', collection => ({
    ...collection,
    auth: { kind: 'basic', username: 'ada', password: 'hunter2-abc' }
  }));
  show();
  press('Save as example');
  await screen.findByTestId('http-example');
  press('Found');
  expect(screen.getByTestId('http-example-body').textContent).toBe(
    '{"echo":"Basic for ada with ••••"}'
  );
});

it('saves nothing without a name, and says what is missing from an example', async () => {
  prompt.mockResolvedValue(null);
  show(reply({ problem: { kind: 'too-large', limit: 10 } }));
  press('Save as example');
  await waitFor(() => expect(prompt).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.getByTestId<HTMLButtonElement>('http-save-example').disabled).toBe(false)
  );
  expect(screen.queryByTestId('http-example')).toBeNull();
  prompt.mockResolvedValue('Part');
  press('Save as example');
  await waitFor(() => expect(alert).toHaveBeenCalled());
  expect(alert.mock.calls[0][0].message).toContain('did not come whole');
  expect(api.readBody).not.toHaveBeenCalled();
});

it('says why an example was not saved', async () => {
  api.readBody.mockRejectedValue(new Error('This reply is no longer kept.'));
  show();
  press('Save as example');
  await waitFor(() => expect(alert).toHaveBeenCalled());
  expect(alert.mock.calls[0][0].message).toBe('This reply is no longer kept.');
  expect(screen.queryByTestId('http-example')).toBeNull();
});
