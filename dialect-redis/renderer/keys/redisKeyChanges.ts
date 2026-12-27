// ──────────────────────────────────────────────
// Says that the window changed a key, to everything that shows it: the table, the drawer and the key's own tab.
// ──────────────────────────────────────────────

import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';

export type RedisKeyChange = {
  readonly connectionId: string;
  readonly database: number;
} & (
  | {
      readonly kind: 'saved';
      readonly key: RedisBytes;
      /** The key before the save: other bytes when it was renamed. */
      readonly previousKey: RedisBytes;
    }
  | { readonly kind: 'deleted'; readonly keys: readonly RedisBytes[] }
);

type Listener = (change: RedisKeyChange) => void;

const listeners = new Set<Listener>();

export function announceKeyChange(change: RedisKeyChange): void {
  for (const listener of [...listeners]) listener(change);
}

/** Returns the unsubscribe. */
export function onKeyChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
