// ──────────────────────────────────────────────
// The key browser's writes from the window: one at a time, its error kept for whoever shows it.
// ──────────────────────────────────────────────

import { useCallback, useRef, useState } from 'react';
import { extensionInvoke } from '@host/renderer/ipc';
import { log as rootLog } from '@host/renderer/log';
import { errorCode, errorMessage } from '@shared/utils/errors';
import {
  redisEditFailureCode,
  type RedisNewKeyValue,
  type RedisSaveKeyRequest
} from '@ext/dialect-redis/shared/redisEdits';

const log = rootLog.child('redis-keys');

export interface RedisWriteOutcome {
  readonly ok: boolean;
  /** The Redis-side code of a failure (`REDIS_CONFLICT`, `REDIS_EXISTS`, `REDIS_READ_ONLY`…). */
  readonly code?: string;
}

export interface RedisWriteFailure {
  readonly message: string;
  readonly code?: string;
}

export interface RedisKeyWrites {
  readonly isBusy: boolean;
  readonly failure: RedisWriteFailure | null;
  clearFailure(): void;
  saveKey(request: RedisSaveKeyRequest): Promise<RedisWriteOutcome>;
  createKey(key: string, value: RedisNewKeyValue, ttlMs?: string): Promise<RedisWriteOutcome>;
}

export function useRedisKeyWrites(connectionId: string, database: number): RedisKeyWrites {
  const [isBusy, setIsBusy] = useState(false);
  const [failure, setFailure] = useState<RedisWriteFailure | null>(null);
  const isInFlight = useRef(false);

  const run = useCallback(
    async (op: string, call: () => Promise<unknown>): Promise<RedisWriteOutcome> => {
      if (isInFlight.current) return { ok: false };
      isInFlight.current = true;
      setIsBusy(true);
      setFailure(null);
      try {
        await call();
        return { ok: true };
      } catch (err) {
        const message = errorMessage(err);
        const code = errorCode(err) ?? redisEditFailureCode(message);
        // Key names and values never go into the log: the op and the code only.
        log.warn('key write failed', { connectionId, database, op, code });
        setFailure({ message, code });
        return { ok: false, code };
      } finally {
        isInFlight.current = false;
        setIsBusy(false);
      }
    },
    [connectionId, database]
  );

  const saveKey = useCallback(
    (request: RedisSaveKeyRequest) =>
      run('save', () => extensionInvoke('redis:save-key', { connectionId, ...request })),
    [connectionId, run]
  );
  const createKey = useCallback(
    (key: string, value: RedisNewKeyValue, ttlMs?: string) =>
      run('create', () =>
        extensionInvoke('redis:create-key', {
          connectionId,
          database,
          key,
          value,
          ...(ttlMs !== undefined && { ttlMs })
        })
      ),
    [connectionId, database, run]
  );
  const clearFailure = useCallback(() => setFailure(null), []);

  return { isBusy, failure, clearFailure, saveKey, createKey };
}
