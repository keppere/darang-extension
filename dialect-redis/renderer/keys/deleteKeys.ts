import { hostDialogs } from '@host/renderer/dialogs';
import { extensionInvoke } from '@host/renderer/ipc';
import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import type { RedisKeySource } from './list/loadKeys';
import { announceKeyChange } from './redisKeyChanges';

const log = rootLog.child('redis-keys');

/** Asks, then deletes the keys one by one; it stops at the first the server refuses, and gives its message. */
export async function confirmAndDeleteKeys(
  source: RedisKeySource,
  keys: readonly RedisBytes[]
): Promise<string | undefined> {
  const isOne = keys.length === 1;
  const isConfirmed = await hostDialogs.confirm({
    title: isOne ? 'Delete this key?' : `Delete ${keys.length} keys?`,
    message: isOne
      ? `Delete "${keys[0].display}" and its value? This cannot be undone.`
      : `Delete ${keys.length} keys and their values? This cannot be undone.`,
    confirmText: 'Delete',
    isDangerous: true
  });
  if (!isConfirmed) return undefined;
  const deleted: RedisBytes[] = [];
  try {
    for (const key of keys) {
      await extensionInvoke('redis:delete-key', { ...source, key: key.bytes });
      deleted.push(key);
    }
    return undefined;
  } catch (err) {
    log.warn('deleting keys failed', { ...source, asked: keys.length, deleted: deleted.length });
    const message = errorMessage(err);
    return isOne ? message : `Deleted ${deleted.length} of ${keys.length} keys. ${message}`;
  } finally {
    if (deleted.length > 0) announceKeyChange({ ...source, kind: 'deleted', keys: deleted });
  }
}
