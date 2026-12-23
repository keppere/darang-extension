// ──────────────────────────────────────────────
// The key browser's writes from the window (R4): one call at a time per tab, its error kept for the pane to show.
// A conflict (`REDIS_CONFLICT`) means the key changed since it was loaded, so the caller reloads it.
// ──────────────────────────────────────────────

import { useCallback, useRef, useState } from 'react';
import { extensionInvoke } from '@host/renderer/ipc';
import { log as rootLog } from '@host/renderer/log';
import { errorCode, errorMessage } from '@shared/utils/errors';
import {
  redisEditFailureCode,
  type RedisEditResult,
  type RedisNewKeyValue,
  type RedisValueEdit
} from '@ext/dialect-redis/shared/redisEdits';

const log = rootLog.child('redis-keys');

export interface RedisEditOutcome {
  ok: boolean;
  /** The Redis-side code of a failure (`REDIS_CONFLICT`, `REDIS_EXISTS`, `REDIS_READ_ONLY`…). */
  code?: string;
  message?: string;
}

export interface RedisKeyEdits {
  readonly busy: boolean;
  readonly error: string | null;
  clearError(): void;
  editValue(key: string, edit: RedisValueEdit): Promise<RedisEditOutcome>;
  createKey(key: string, value: RedisNewKeyValue, ttlMs?: string): Promise<RedisEditOutcome>;
  setTtl(key: string, ttlMs: string | null): Promise<RedisEditOutcome>;
  renameKey(key: string, newKey: string, overwrite?: boolean): Promise<RedisEditOutcome>;
  deleteKey(key: string): Promise<RedisEditOutcome>;
}

export function useRedisKeyEdits(connectionId: string, database: number): RedisKeyEdits {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const run = useCallback(
    async (op: string, call: () => Promise<RedisEditResult>): Promise<RedisEditOutcome> => {
      if (inFlight.current) return { ok: false, message: 'Another change is still saving.' };
      inFlight.current = true;
      setBusy(true);
      setError(null);
      try {
        await call();
        return { ok: true };
      } catch (err) {
        const message = errorMessage(err);
        const code = errorCode(err) ?? redisEditFailureCode(message);
        // Key names and values never go into the log: the op and the code only.
        log.warn('key edit failed', { connectionId, database, op, code });
        setError(message);
        return { ok: false, message, ...(code && { code }) };
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [connectionId, database]
  );

  const editValue = useCallback(
    (key: string, edit: RedisValueEdit) =>
      run(edit.kind, () =>
        extensionInvoke('redis:edit-value', { connectionId, database, key, edit })
      ),
    [connectionId, database, run]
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

  const setTtl = useCallback(
    (key: string, ttlMs: string | null) =>
      run('ttl', () =>
        extensionInvoke('redis:set-key-ttl', { connectionId, database, key, ttlMs })
      ),
    [connectionId, database, run]
  );

  const renameKey = useCallback(
    (key: string, newKey: string, overwrite = false) =>
      run('rename', () =>
        extensionInvoke('redis:rename-key', {
          connectionId,
          database,
          key,
          newKey,
          ...(overwrite && { overwrite: true })
        })
      ),
    [connectionId, database, run]
  );

  const deleteKey = useCallback(
    (key: string) =>
      run('delete', () => extensionInvoke('redis:delete-key', { connectionId, database, key })),
    [connectionId, database, run]
  );

  const clearError = useCallback(() => setError(null), []);

  return { busy, error, clearError, editValue, createKey, setTtl, renameKey, deleteKey };
}
