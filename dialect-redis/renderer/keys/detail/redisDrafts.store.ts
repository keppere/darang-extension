// ──────────────────────────────────────────────
// The unsaved changes of every key, outside the components: the app unmounts tabs that were not used for a while, and
// the drawer moves from key to key. In memory only, since a value can hold personal data.
// ──────────────────────────────────────────────

import { create } from 'zustand';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import { changeCount, isEmptyDraft, type RedisKeyDraft } from './redisKeyDraft';

export interface RedisKeyTarget {
  readonly connectionId: string;
  readonly database: number;
  readonly key: RedisBytes;
}

export interface RedisKeyDraftRecord {
  readonly target: RedisKeyTarget;
  readonly draft: RedisKeyDraft;
  /** The value's start as the draft leaves it, for the key's row. */
  readonly preview?: string;
}

type DraftRecords = Readonly<Record<string, RedisKeyDraftRecord>>;

const useDraftsStore = create<{ readonly records: DraftRecords }>(() => ({ records: {} }));

/** Tells one key of one database of one connection from every other. */
export function redisKeyId({ connectionId, database, key }: RedisKeyTarget): string {
  return JSON.stringify([connectionId, database, key.bytes]);
}

export function useDraftRecords(): DraftRecords {
  return useDraftsStore(s => s.records);
}

export function useDraftRecord(target: RedisKeyTarget): RedisKeyDraftRecord | undefined {
  const id = redisKeyId(target);
  return useDraftsStore(s => s.records[id]);
}

export function draftRecord(target: RedisKeyTarget): RedisKeyDraftRecord | undefined {
  return useDraftsStore.getState().records[redisKeyId(target)];
}

/** The drafts that hold a change, in one database of a connection. */
export function unsavedDrafts(connectionId: string, database: number): RedisKeyDraftRecord[] {
  return Object.values(useDraftsStore.getState().records).filter(
    ({ target, draft }) =>
      target.connectionId === connectionId && target.database === database && changeCount(draft) > 0
  );
}

export function saveDraft(target: RedisKeyTarget, draft: RedisKeyDraft, preview?: string): void {
  if (isEmptyDraft(draft)) {
    dropDrafts([target]);
    return;
  }
  useDraftsStore.setState(({ records }) => ({
    records: { ...records, [redisKeyId(target)]: { target, draft, preview } }
  }));
}

export function dropDrafts(targets: readonly RedisKeyTarget[]): void {
  const gone = new Set(targets.map(redisKeyId));
  useDraftsStore.setState(state => {
    const left = Object.entries(state.records).filter(([id]) => !gone.has(id));
    return left.length === Object.keys(state.records).length
      ? state
      : { records: Object.fromEntries(left) };
  });
}

/** Calls `listener` after every change of a draft. Returns the unsubscribe. */
export function onDraftsChanged(listener: () => void): () => void {
  return useDraftsStore.subscribe(listener);
}
