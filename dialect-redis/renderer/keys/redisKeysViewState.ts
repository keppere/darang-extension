import { listTabs } from '@host/renderer/tabs';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import type { RedisScanFilter } from './redisScanReducer';

/** Where a Keys tab was: going Home unmounts it, and coming back should not start over. */
export interface RedisKeysViewState extends RedisScanFilter {
  readonly expandedPaths: ReadonlySet<string>;
  readonly selectedKey: RedisBytes | null;
}

// In memory only, and dropped with the tab: key names are the user's data.
const viewStates = new Map<string, RedisKeysViewState>();

export function readKeysViewState(tabId: string): RedisKeysViewState | undefined {
  return viewStates.get(tabId);
}

export function saveKeysViewState(tabId: string, state: RedisKeysViewState): void {
  const open = new Set(listTabs('redis-keys').map(tab => tab.tabId));
  for (const id of viewStates.keys()) if (!open.has(id)) viewStates.delete(id);
  viewStates.set(tabId, state);
}
