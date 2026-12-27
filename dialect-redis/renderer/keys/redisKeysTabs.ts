// ──────────────────────────────────────────────
// The two tabs of the key browser, both under their connection's database: the key table (`redis-keys`, one per
// database) and one key's detail (`redis-key`). A key's unsaved changes belong to its own tab where it has one, and to
// the table's tab otherwise.
// ──────────────────────────────────────────────

import { createElement, lazy, useEffect } from 'react';
import { KeyRound } from 'lucide-react';
import type { RendererContext } from '@host/renderer/lifecycle';
import { setTabDirty } from '@host/renderer/objectEditors';
import type { TabKindDef } from '@host/renderer/tabKinds';
import {
  dropTabs,
  focusTab,
  listTabs,
  openTab,
  readTabPayload,
  renameTab,
  updateTabPayload
} from '@host/renderer/tabs';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import {
  dropDrafts,
  onDraftsChanged,
  redisKeyId,
  unsavedDrafts,
  type RedisKeyDraftRecord,
  type RedisKeyTarget
} from './detail/redisDrafts.store';
import { RedisTypeIcon } from './redisKeyTypes';
import { onKeyChange, type RedisKeyChange } from './redisKeyChanges';
import { forgetKeysView } from './redisKeysView';

export interface RedisKeysTabPayload {
  readonly connectionId: string;
  readonly database: number;
  /** The connection's read-only switch when the tab was opened (the worker refuses writes anyway). */
  readonly readOnly?: boolean;
}

export interface RedisKeyTabPayload extends RedisKeysTabPayload {
  readonly key: RedisBytes;
  /** `TYPE`, for the icon. */
  readonly type: string;
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    'redis-keys': RedisKeysTabPayload;
    'redis-key': RedisKeyTabPayload;
  }
}

const KEYS_TAB = 'redis-keys';
const KEY_TAB = 'redis-key';

const isSameDatabase = (a: RedisKeysTabPayload, b: RedisKeysTabPayload) =>
  a.connectionId === b.connectionId && a.database === b.database;

/** Opens the key table of a database, or focuses the tab that has it. */
export function openRedisKeysTab(payload: RedisKeysTabPayload): void {
  const existing = listTabs(KEYS_TAB).find(ref => isSameDatabase(ref.payload, payload));
  if (existing) {
    updateTabPayload(existing.tabId, KEYS_TAB, () => payload);
    focusTab(existing.tabId);
    return;
  }
  openTab(KEYS_TAB, payload, {
    title: 'Keys',
    connectionId: payload.connectionId,
    database: `db${payload.database}`
  });
}

function keyTabs(target: RedisKeyTarget) {
  const id = redisKeyId(target);
  return listTabs(KEY_TAB).filter(({ payload }) => redisKeyId(payload) === id);
}

/** Opens a key's detail as a tab of its own, or focuses it. */
export function openRedisKeyTab(payload: RedisKeyTabPayload): void {
  const [existing] = keyTabs(payload);
  if (existing) {
    focusTab(existing.tabId);
    return;
  }
  openTab(KEY_TAB, payload, {
    title: payload.key.display,
    connectionId: payload.connectionId,
    database: `db${payload.database}`
  });
  markUnsavedTabs();
}

/** The tabs of a key that was renamed go on with its new name; those of a deleted one close. */
function followKeyChange(change: RedisKeyChange): void {
  const { connectionId, database } = change;
  if (change.kind === 'deleted') {
    const targets = change.keys.map(key => ({ connectionId, database, key }));
    dropDrafts(targets);
    dropTabs(targets.flatMap(keyTabs).map(({ tabId }) => tabId));
    return;
  }
  if (change.key.bytes === change.previousKey.bytes) return;
  for (const { tabId } of keyTabs({ connectionId, database, key: change.previousKey })) {
    updateTabPayload(tabId, KEY_TAB, payload => ({ ...payload, key: change.key }));
    renameTab(tabId, change.key.display);
  }
}

function keysTabDrafts(payload: RedisKeysTabPayload): RedisKeyDraftRecord[] {
  const inOwnTab = new Set(listTabs(KEY_TAB).map(ref => redisKeyId(ref.payload)));
  return unsavedDrafts(payload.connectionId, payload.database).filter(
    ({ target }) => !inOwnTab.has(redisKeyId(target))
  );
}

function keyTabDrafts(payload: RedisKeyTabPayload): RedisKeyDraftRecord[] {
  const id = redisKeyId(payload);
  return unsavedDrafts(payload.connectionId, payload.database).filter(
    ({ target }) => redisKeyId(target) === id
  );
}

/** The dot beside a tab's name, and whether Ctrl+S reaches it. */
function markUnsavedTabs(): void {
  for (const { tabId, payload } of listTabs(KEYS_TAB)) {
    setTabDirty(tabId, keysTabDrafts(payload).length > 0);
  }
  for (const { tabId, payload } of listTabs(KEY_TAB)) {
    setTabDirty(tabId, keyTabDrafts(payload).length > 0);
  }
}

function unsavedKeys<K extends typeof KEYS_TAB | typeof KEY_TAB>(
  kind: K,
  draftsOf: (payload: NonNullable<ReturnType<typeof readTabPayload<K>>>) => unknown[]
): TabKindDef<K>['unsavedEdits'] {
  return {
    count(tabId) {
      const payload = readTabPayload(tabId, kind);
      return payload ? draftsOf(payload).length : 0;
    },
    describe: count =>
      count === 1 ? 'a key with unsaved changes' : `${count} keys with unsaved changes`
  };
}

const LazyKeysTab = lazy(() => import('./RedisKeysTab').then(m => ({ default: m.RedisKeysTab })));
const LazyKeyTab = lazy(() => import('./RedisKeyTab').then(m => ({ default: m.RedisKeyTab })));

/** Keeps the tabs in step with the keys and their unsaved changes. */
function RedisKeyTabsEffect(): null {
  useEffect(() => {
    const stops = [onDraftsChanged(markUnsavedTabs), onKeyChange(followKeyChange)];
    return () => stops.forEach(stop => stop());
  }, []);
  return null;
}

export function registerRedisKeyTabs(ctx: RendererContext): void {
  ctx.tabKinds.register({
    id: KEYS_TAB,
    title: 'Keys',
    component: LazyKeysTab,
    icon: () => createElement(KeyRound, { size: 14, className: 'text-accent' }),
    scope: 'session',
    persisted: true,
    ownsSave: true,
    unsavedEdits: unsavedKeys(KEYS_TAB, keysTabDrafts),
    onClosed(payload, tabId) {
      forgetKeysView(tabId);
      dropDrafts(keysTabDrafts(payload).map(({ target }) => target));
    }
  });
  ctx.tabKinds.register({
    id: KEY_TAB,
    title: 'Key',
    component: LazyKeyTab,
    icon: ({ type }) => createElement(RedisTypeIcon, { type }),
    scope: 'session',
    persisted: true,
    ownsSave: true,
    unsavedEdits: unsavedKeys(KEY_TAB, keyTabDrafts),
    onClosed: payload => dropDrafts([payload])
  });
  ctx.appEffects.register(RedisKeyTabsEffect);
}
