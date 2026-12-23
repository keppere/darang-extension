// ──────────────────────────────────────────────
// Which RedisJSON and Search commands a connection's server has (R11 #487, decision Q6), read once per connection
// and shared by the tabs (a reconnect reaches the same server). A failed read means no module actions, and is read
// again on the next mount.
// ──────────────────────────────────────────────

import { useEffect, useState } from 'react';
import { extensionInvoke } from '@host/renderer/ipc';
import {
  NO_REDIS_MODULE_FEATURES,
  type RedisModuleFeatures
} from '@ext/dialect-redis/shared/redisModules';

const cache = new Map<string, Promise<RedisModuleFeatures>>();
const known = new Map<string, RedisModuleFeatures>();

function readFeatures(connectionId: string): Promise<RedisModuleFeatures> {
  let pending = cache.get(connectionId);
  if (!pending) {
    pending = extensionInvoke('redis:module-features', { connectionId }).then(
      found => {
        known.set(connectionId, found);
        return found;
      },
      () => {
        cache.delete(connectionId);
        return NO_REDIS_MODULE_FEATURES;
      }
    );
    cache.set(connectionId, pending);
  }
  return pending;
}

/** What a tab has already read for this connection, or null before then (the navigator cannot wait for it). */
export function knownRedisModuleFeatures(connectionId: string): RedisModuleFeatures | null {
  return known.get(connectionId) ?? null;
}

/** The connection's module features, or null while they are read. */
export function useRedisModuleFeatures(connectionId: string): RedisModuleFeatures | null {
  const [features, setFeatures] = useState<RedisModuleFeatures | null>(null);
  useEffect(() => {
    let live = true;
    void readFeatures(connectionId).then(found => {
      if (live) setFeatures(found);
    });
    return () => {
      live = false;
    };
  }, [connectionId]);
  return features;
}
