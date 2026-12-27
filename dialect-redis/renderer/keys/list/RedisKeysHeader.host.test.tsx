// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RedisKeySearch } from './redisKeyListReducer';

const invoke = vi.fn();
vi.hoisted(() => {
  const bridge: unknown = new Proxy(() => undefined, { get: () => bridge, apply: () => bridge });
  vi.stubGlobal('electron', bridge);
});
vi.mock('@host/renderer/ipc', () => ({
  extensionInvoke: (channel: string, req: unknown) => invoke(channel, req)
}));
const { RedisKeysHeader } = await import('./RedisKeysHeader');

const onSearch = vi.fn();
const onEnterTable = vi.fn();
const EVERY_KEY: RedisKeySearch = { mode: 'name', text: '', type: '' };

const header = (search: RedisKeySearch = EVERY_KEY, canSearchContent = true) => (
  <RedisKeysHeader
    connectionId="c1"
    search={search}
    canSearchContent={canSearchContent}
    onSearch={onSearch}
    onEnterTable={onEnterTable}
  />
);
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('the search by name', () => {
  it('goes to the server once the typing pauses, or at once with Enter', async () => {
    render(header());
    const search = screen.getByTestId('redis-keys-search');
    for (const value of ['c', 'ca', 'cart']) {
      fireEvent.change(search, { target: { value } });
      await settle(100);
    }
    expect(onSearch).not.toHaveBeenCalled();
    await settle(300);
    expect(onSearch.mock.calls).toEqual([[{ mode: 'name', text: 'cart', type: '' }]]);
    fireEvent.change(search, { target: { value: 'menu' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onSearch).toHaveBeenLastCalledWith({ mode: 'name', text: 'menu', type: '' });
  });

  it('goes to the table with the arrow down', () => {
    render(header());
    fireEvent.keyDown(screen.getByTestId('redis-keys-search'), { key: 'ArrowDown' });
    expect(onEnterTable).toHaveBeenCalledOnce();
  });

  it('takes over a search that was cleared elsewhere', () => {
    const { rerender } = render(header({ mode: 'name', text: 'zzz', type: '' }));
    rerender(header());
    expect((screen.getByTestId('redis-keys-search') as HTMLInputElement).value).toBe('');
  });
});

describe('the search by content', () => {
  const serve = (names: string[]) =>
    invoke.mockImplementation((channel: string) =>
      Promise.resolve(
        channel === 'redis:search-indexes'
          ? names
          : { fields: [{ name: 'roast', attribute: 'roast', type: 'TAG' }] }
      )
    );

  it('is offered only where the server has it', () => {
    render(header(EVERY_KEY, false));
    expect(screen.queryByRole('radio', { name: 'By content' })).toBeNull();
  });

  it('opens on the first index with everything in it, and runs what is typed', async () => {
    serve(['idx:menu', 'idx:orders']);
    render(header());
    fireEvent.click(screen.getByRole('radio', { name: 'By content' }));
    await settle();
    const everything = { mode: 'content', index: 'idx:menu', query: '*', fields: ['roast'] };
    expect(onSearch.mock.calls).toEqual([[everything]]);
    const query = screen.getByTestId('redis-search-query');
    fireEvent.change(query, { target: { value: '@roast:{dark}' } });
    await settle(1000);
    expect(onSearch).toHaveBeenCalledOnce();
    fireEvent.keyDown(query, { key: 'Enter' });
    await settle();
    expect(onSearch).toHaveBeenLastCalledWith({ ...everything, query: '@roast:{dark}' });
  });

  it('says how to make an index when there is none', async () => {
    serve([]);
    render(header());
    fireEvent.click(screen.getByRole('radio', { name: 'By content' }));
    await settle();
    expect(screen.getByTestId('redis-search-none').textContent).toContain('FT.CREATE');
  });

  it('keeps quiet when its answer comes after going back to the names', async () => {
    serve(['idx:menu']);
    render(header());
    fireEvent.click(screen.getByRole('radio', { name: 'By content' }));
    fireEvent.click(screen.getByRole('radio', { name: 'By name' }));
    await settle(1000);
    expect(onSearch).not.toHaveBeenCalled();
  });
});
