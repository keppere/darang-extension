// ──────────────────────────────────────────────
// What each open Keys tab looked at, kept while the app has the tab unmounted. In memory only: a saved session must not
// hold key names the user searched for.
// ──────────────────────────────────────────────

import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import type { RedisKeyQuery } from './list/redisKeyListReducer';

export interface RedisKeysView {
  readonly query: RedisKeyQuery;
  /** The key in the drawer. */
  readonly openKey: RedisBytes | null;
}

const views = new Map<string, RedisKeysView>();

export const readKeysView = (tabId: string): RedisKeysView | undefined => views.get(tabId);

export function keepKeysView(tabId: string, view: RedisKeysView): void {
  views.set(tabId, view);
}

export function forgetKeysView(tabId: string): void {
  views.delete(tabId);
}
