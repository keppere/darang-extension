// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TabViewProps } from '@host/renderer/tabKinds';
import {
  NO_REDIS_MODULE_FEATURES,
  type RedisModuleFeatures
} from '@ext/dialect-redis/shared/redisModules';

const invokeMock = vi.fn();
vi.mock('@host/renderer/ipc', () => ({
  extensionInvoke: (channel: string, req: unknown) => invokeMock(channel, req)
}));

const { RedisSearchTab, splitSearchOptions } = await import('./RedisSearchTab');
const { knownRedisModuleFeatures } = await import('../keys/useRedisModuleFeatures');

const FULL: RedisModuleFeatures = {
  jsonGet: true,
  jsonSet: true,
  jsonDel: true,
  searchList: true,
  searchInfo: true,
  search: true,
  aggregate: true
};
let connection = 0;

function renderTab(features: RedisModuleFeatures) {
  const connectionId = `s${++connection}`;
  invokeMock.mockImplementation((channel: string) => {
    switch (channel) {
      case 'redis:module-features':
        return Promise.resolve(features);
      case 'redis:search-indexes':
        return Promise.resolve(['idx:people']);
      case 'redis:search-info':
        return Promise.resolve({
          name: 'idx:people',
          keyType: 'HASH',
          prefixes: ['person:'],
          fields: [{ name: 'name', alias: null, type: 'TEXT' }],
          numDocs: '2',
          percentIndexed: '1',
          indexingFailures: '0'
        });
      case 'redis:search-query':
        return Promise.resolve({
          columns: ['key', 'name'],
          rows: [{ key: 'person:1', name: 'Ann' }],
          total: '1'
        });
      default:
        return Promise.reject(new Error(channel));
    }
  });
  const props = {
    payload: { connectionId, database: 0 }
  } as unknown as TabViewProps<'redis-search'>;
  render(<RedisSearchTab {...props} />);
  return connectionId;
}

describe('splitSearchOptions', () => {
  it('splits options as the console does, keeping quoted words together', () => {
    expect(splitSearchOptions('')).toEqual([]);
    expect(splitSearchOptions('LIMIT 0 10')).toEqual(['LIMIT', '0', '10']);
    expect(splitSearchOptions('RETURN 1 name SORTBY name "DESC"')).toEqual([
      'RETURN',
      '1',
      'name',
      'SORTBY',
      'name',
      'DESC'
    ]);
  });
});

describe('RedisSearchTab', () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });
  afterEach(cleanup);

  it('says the server has no Search where FT._LIST is missing, and remembers it for the navigator', async () => {
    const connectionId = renderTab(NO_REDIS_MODULE_FEATURES);
    expect(await screen.findByTestId('redis-search-unavailable')).toBeTruthy();
    expect(knownRedisModuleFeatures(connectionId)?.searchList).toBe(false);
  });

  it('lists indexes, shows one and runs a query into rows', async () => {
    const connectionId = renderTab(FULL);
    fireEvent.click(await screen.findByTestId('redis-search-index'));
    expect((await screen.findByTestId('redis-search-docs')).textContent).toBe('2 documents');
    fireEvent.change(screen.getByTestId('redis-search-query'), { target: { value: '@name:Ann' } });
    fireEvent.click(screen.getByTestId('redis-search-run'));
    expect((await screen.findAllByTestId('redis-search-row'))[0]!.textContent).toContain('Ann');
    expect(invokeMock).toHaveBeenCalledWith('redis:search-query', {
      connectionId,
      database: 0,
      index: 'idx:people',
      mode: 'search',
      query: '@name:Ann',
      args: ['LIMIT', '0', '50']
    });
    expect(screen.getByRole('radiogroup', { name: 'Query kind' })).toBeTruthy();
  });

  it('offers only Search where the server has no FT.AGGREGATE', async () => {
    renderTab({ ...FULL, aggregate: false });
    fireEvent.click(await screen.findByTestId('redis-search-index'));
    await waitFor(() => expect(screen.getByTestId('redis-search-run')).toBeTruthy());
    expect(screen.queryByRole('radiogroup', { name: 'Query kind' })).toBeNull();
  });
});
