import { afterEach, describe, expect, it, vi } from 'vitest';
import { detailsOf, keyOf } from './keyList.fixtures';
import {
  LIST_START,
  type RedisKeyListRequest,
  type RedisKeyQuery,
  type RedisKeyRowsLoaded
} from './redisKeyListReducer';

const invoke = vi.fn();
vi.mock('@host/renderer/ipc', () => ({
  extensionInvoke: (channel: string, req: unknown) => invoke(channel, req)
}));
const { KEY_SORT_MAX, loadKeys } = await import('./loadKeys');

const SOURCE = { connectionId: 'c1', database: 2 };
const EVERY_KEY: RedisKeyQuery = { search: { mode: 'name', text: '', type: '' }, sort: null };

interface ScanReply {
  keys: string[];
  done?: boolean;
  totalKeys?: string;
}

/** Answers the scans in order; `memory` gives a key's size, and a key without one is gone. */
function serve(scans: ScanReply[], memory: (name: string) => string | undefined = () => '1') {
  const queue = [...scans];
  invoke.mockImplementation((channel: string, req: { keys: string[] }) => {
    if (channel === 'redis:scan-keys') {
      const { keys, done = queue.length === 0, totalKeys } = queue.shift() ?? { keys: [] };
      return Promise.resolve({ keys: keys.map(keyOf), done, totalKeys, cursor: { node: 'next' } });
    }
    if (channel === 'redis:key-details') {
      return Promise.resolve(
        req.keys.map(key => {
          const memoryBytes = memory(Buffer.from(key, 'base64').toString());
          return memoryBytes === undefined ? { type: 'none' } : detailsOf({ memoryBytes });
        })
      );
    }
    return Promise.resolve(undefined);
  });
}

async function load(
  over: Partial<Parameters<typeof loadKeys>[0]> & { request?: RedisKeyListRequest } = {}
) {
  const parts: RedisKeyRowsLoaded[] = [];
  const onSortProgress = vi.fn();
  await loadKeys({
    source: SOURCE,
    query: EVERY_KEY,
    request: { id: 1, kind: 'first', count: 3 },
    position: LIST_START,
    shownKeys: [],
    signal: new AbortController().signal,
    onLoaded: part => parts.push(part),
    onSortProgress,
    ...over
  });
  return {
    parts: parts.map(({ rows }) => rows.map(({ key }) => key.display)),
    last: parts.at(-1),
    onSortProgress
  };
}

const scans = () =>
  invoke.mock.calls.filter(([channel]) => channel === 'redis:scan-keys').map(([, req]) => req);

afterEach(() => invoke.mockReset());

describe('loadKeys by name', () => {
  it('goes on scanning until it has a page, keeps the rest for the next, and shows each part', async () => {
    serve([{ keys: ['a'], totalKeys: '9' }, { keys: [] }, { keys: ['b', 'c', 'd', 'e'] }]);
    const { parts, last } = await load();
    expect(parts).toEqual([['a'], ['b', 'c']]);
    expect(last?.position.waiting.map(key => key.display)).toEqual(['d', 'e']);
    expect(last?.position.isComplete).toBe(true);
    expect(scans()[0]).toMatchObject({ connectionId: 'c1', database: 2, match: undefined });
  });

  it('lets the server do the search, by name and type', async () => {
    serve([{ keys: ['cart:1'] }]);
    await load({ query: { search: { mode: 'name', text: 'cart', type: 'hash' }, sort: null } });
    expect(scans()[0]).toMatchObject({ match: '*cart*', type: 'hash' });
  });

  it('leaves out keys that are shown already, come twice, or are gone', async () => {
    serve([{ keys: ['a', 'b', 'b', 'gone', 'c'] }], name => (name === 'gone' ? undefined : '1'));
    const { parts } = await load({
      request: { id: 2, kind: 'more', count: 10 },
      shownKeys: [keyOf('a')]
    });
    expect(parts).toEqual([['b', 'c']]);
  });

  it('goes on when every key it found is gone by the time it reads them', async () => {
    serve([{ keys: ['x', 'y', 'z'] }, { keys: ['a', 'b', 'c'] }], name =>
      'xyz'.includes(name) ? undefined : '1'
    );
    const { parts } = await load();
    expect(parts).toEqual([['a', 'b', 'c']]);
  });

  it('answers a search that finds nothing', async () => {
    serve([{ keys: [] }, { keys: [] }]);
    const { parts, last } = await load();
    expect(parts).toEqual([[]]);
    expect(last?.position.isComplete).toBe(true);
  });

  it('stops, here and in the worker', async () => {
    const controller = new AbortController();
    invoke.mockImplementation((channel: string) => {
      if (channel === 'redis:scan-keys') controller.abort();
      return Promise.resolve({ keys: [], done: false });
    });
    await expect(load({ signal: controller.signal })).rejects.toThrow();
    expect(scans()).toHaveLength(1);
    expect(invoke).toHaveBeenCalledWith('redis:cancel', {
      connectionId: 'c1',
      requestId: (scans()[0] as { requestId: string }).requestId
    });
  });
});

describe('loadKeys in the order of a database sort', () => {
  const byMemory: RedisKeyQuery = {
    ...EVERY_KEY,
    sort: { column: 'Memory', direction: 'DESC', type: 'database' }
  };

  it('reads every key first, and then shows a page of them', async () => {
    const sizes: Record<string, string> = { a: '5', b: '700', c: '60', d: '9' };
    serve([{ keys: ['a', 'b'], totalKeys: '4' }, { keys: ['c', 'd'] }], name => sizes[name]);
    const { parts, last, onSortProgress } = await load({ query: byMemory });
    expect(onSortProgress.mock.calls).toEqual([[2], [4]]);
    expect(parts).toEqual([['b', 'c', 'd']]);
    expect(last).toMatchObject({ total: 4, databaseSize: 4 });

    const more = await load({
      query: byMemory,
      request: { id: 2, kind: 'more', count: 3 },
      position: last?.position,
      shownKeys: ['b', 'c', 'd'].map(keyOf)
    });
    expect(more.parts).toEqual([['a']]);
    expect(more.last?.total).toBe(4);
  });

  it('refuses a database that is too large, after one scan', async () => {
    serve([{ keys: ['a'], totalKeys: String(KEY_SORT_MAX + 1), done: false }, { keys: [] }]);
    await expect(load({ query: byMemory })).rejects.toThrow('more than 100,000');
    expect(scans()).toHaveLength(1);
  });
});

describe('loadKeys by content', () => {
  it('asks the index for a page of its fields, in the order of a database sort', async () => {
    invoke.mockImplementation((channel: string) =>
      Promise.resolve(
        channel === 'redis:search-query'
          ? { total: '7', rows: [{ key: keyOf('menu:1'), fields: { roast: 'dark' } }] }
          : [detailsOf()]
      )
    );
    const { last } = await load({
      query: {
        search: { mode: 'content', index: 'idx', query: '@roast:{dark}', fields: ['roast'] },
        sort: { column: 'roast', direction: 'ASC', type: 'database' }
      },
      request: { id: 2, kind: 'more', count: 1 },
      position: { ...LIST_START, offset: 3 }
    });
    expect(invoke).toHaveBeenCalledWith(
      'redis:search-query',
      expect.objectContaining({
        index: 'idx',
        query: '@roast:{dark}',
        offset: 3,
        count: 1,
        fields: ['roast'],
        sortBy: { field: 'roast', direction: 'ASC' }
      })
    );
    expect(last).toMatchObject({ total: 7, position: { offset: 4, isComplete: false } });
    expect(last?.rows[0].fields).toEqual({ roast: 'dark' });
  });
});
