// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LiveEntry } from '@ext/http/shared/live.types';

const { httpApi } = vi.hoisted(() => ({
  httpApi: { readLive: vi.fn(), readLiveText: vi.fn() }
}));
vi.mock('../http.api', () => ({ httpApi }));

const { copyText } = vi.hoisted(() => ({ copyText: vi.fn(async (_text: string) => true) }));
vi.mock('../response/copyText', () => ({ copyText }));

import { LiveLogView } from './LiveLogView';

const PAGE = 200;
let log: LiveEntry[];
const add = (count: number, entry: Partial<LiveEntry> = {}) => {
  for (let left = count; left > 0; left -= 1) {
    const id = log.length + 1;
    log.push({
      id,
      at: 0,
      from: 'server',
      kind: 'text',
      preview: `message ${id}`,
      size: 9,
      hasMore: false,
      ...entry
    });
  }
};

beforeEach(() => {
  log = [];
  httpApi.readLive.mockReset().mockImplementation(async (_id: string, from: number) => ({
    entries: log.slice(Math.max(from, 1) - 1).slice(0, PAGE),
    nextId: log.length + 1,
    firstId: 1
  }));
  httpApi.readLiveText.mockReset();
});
afterEach(cleanup);

const view = (nextId?: number) => (
  <StrictMode>
    <LiveLogView liveId="a" nextId={nextId} />
  </StrictMode>
);
const rows = () => screen.queryAllByTestId('http-live-server').map(row => row.textContent);

it('shows the end of the log as it grows, each message once', async () => {
  add(2);
  const { rerender } = render(view(3));
  await screen.findByText('message 2');
  add(300);
  rerender(view(303));
  await screen.findByText('message 302');
  expect(rows()).toHaveLength(PAGE);
  expect(rows()[0]).toContain('message 103');
});

it('shows the end of a connection that is over', async () => {
  add(450);
  render(view());
  await screen.findByText('message 450');
  fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }));
  await screen.findByText('message 60');
  expect(screen.queryByText('message 450')).toBeNull();
  fireEvent.click(screen.getByTestId('http-live-follow'));
  await screen.findByText('message 450');
});

it('stays where it is while a message is open, and reads the whole of it', async () => {
  add(1, { preview: '{"a":1', hasMore: true });
  httpApi.readLiveText.mockResolvedValue({ text: '{"a":1}', isCut: false });
  const { rerender } = render(view(2));
  fireEvent.click(await screen.findByRole('button', { name: /"a":1/ }));
  await waitFor(() => expect(screen.getByText(/"a": 1/).textContent).toBe('{\n  "a": 1\n}'));
  add(1);
  rerender(view(3));
  expect(rows()).toHaveLength(1);
  fireEvent.click(screen.getByTestId('http-live-follow'));
  await screen.findByText('message 2');
});

it('shows what was kept of a message that was cut, as it came', async () => {
  add(1, { preview: '{"a":"', hasMore: true });
  httpApi.readLiveText.mockResolvedValue({ text: '{"a":"xxxx', isCut: true });
  render(view(2));
  fireEvent.click(await screen.findByRole('button', { name: /"a":"/ }));
  expect(await screen.findByText('{"a":"xxxx')).toBeDefined();
});

it('says why a log cannot be read', async () => {
  httpApi.readLive.mockRejectedValue(new Error('The log of this connection is gone.'));
  render(view(2));
  expect((await screen.findByRole('alert')).textContent).toContain('is gone');
});

it('goes to the end when that was asked for after an earlier page', async () => {
  add(450);
  render(view(451));
  await screen.findByText('message 450');
  const read = httpApi.readLive.getMockImplementation();
  let bringEarlier = () => {};
  httpApi.readLive.mockImplementationOnce(
    (id: string, from: number) =>
      new Promise(resolve => {
        bringEarlier = () => resolve(read?.(id, from));
      })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }));
  fireEvent.click(screen.getByTestId('http-live-follow'));
  await act(async () => bringEarlier());
  expect(screen.getByText('message 450')).toBeTruthy();
  expect(screen.queryByText('message 60')).toBeNull();
});

it('copies what is on screen even after the log dropped it', async () => {
  add(1, { preview: 'short' });
  render(view(2));
  fireEvent.click(await screen.findByRole('button', { name: /short/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Copy the message' }));
  await waitFor(() => expect(copyText).toHaveBeenCalledWith('short'));
  expect(httpApi.readLiveText).not.toHaveBeenCalled();
});
