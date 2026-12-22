import { lazy } from 'react';
import { focusTab, listTabs, openTab, updateTabPayload } from '@host/renderer/tabs';
import { sanitizeRedisKeyDelimiter } from '@ext/dialect-redis/shared';

export interface RedisKeysTabPayload {
  readonly connectionId: string;
  readonly database: number;
  readonly delimiter?: string;
  /** The connection's read-only switch when the tab was opened: the pane then only views (the worker refuses writes anyway). */
  readonly readOnly?: boolean;
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'redis-keys': RedisKeysTabPayload;
  }
}

export const REDIS_KEYS_TAB_KIND = 'redis-keys' as const;

export function redisKeysTabTitle(database: number): string {
  return `Keys · db${database}`;
}

/** Opens the key browser tab for `(connectionId, database)`, focusing the existing tab if already open. */
export function openRedisKeysTab(target: {
  connectionId: string;
  database: number;
  delimiter?: string;
  readOnly?: boolean;
}): string {
  const readOnly = target.readOnly === true;
  const existing = listTabs(REDIS_KEYS_TAB_KIND).find(
    ref =>
      ref.payload.connectionId === target.connectionId && ref.payload.database === target.database
  );
  if (existing) {
    if ((existing.payload.readOnly === true) !== readOnly) {
      updateTabPayload(existing.tabId, REDIS_KEYS_TAB_KIND, prev => ({ ...prev, readOnly }));
    }
    focusTab(existing.tabId);
    return existing.tabId;
  }
  const delimiter = sanitizeRedisKeyDelimiter(target.delimiter);
  const payload: RedisKeysTabPayload = {
    connectionId: target.connectionId,
    database: target.database,
    ...(delimiter !== undefined ? { delimiter } : {}),
    ...(readOnly ? { readOnly } : {})
  };
  return openTab(REDIS_KEYS_TAB_KIND, payload, { title: redisKeysTabTitle(target.database) });
}

export const LazyRedisKeysTab = lazy(() =>
  import('./RedisKeysTab').then(module => ({ default: module.RedisKeysTab }))
);
