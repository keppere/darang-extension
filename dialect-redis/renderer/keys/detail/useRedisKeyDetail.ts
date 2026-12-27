// ──────────────────────────────────────────────
// One key's detail: what the server has, the draft over it, and the save.
// ──────────────────────────────────────────────

import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { redisBytesFromBase64 } from '../redisEditBytes';
import { announceKeyChange, onKeyChange } from '../redisKeyChanges';
import { useRedisKeyWrites, type RedisWriteFailure } from '../useRedisKeyWrites';
import {
  draftRecord,
  dropDrafts,
  saveDraft,
  useDraftRecord,
  type RedisKeyTarget
} from './redisDrafts.store';
import { loadedEntries } from './redisEntries';
import {
  changeCount,
  draftPreview,
  draftProblem,
  draftSaveRequest,
  emptyDraft,
  type RedisKeyDraft
} from './redisKeyDraft';
import { useRedisKeyValue } from './useRedisKeyValue';

export function useRedisKeyDetail(target: RedisKeyTarget, jsonPath: string) {
  const value = useRedisKeyValue(target, jsonPath);
  const writes = useRedisKeyWrites(target.connectionId, target.database);
  const [isSaving, setIsSaving] = useState(false);
  /** Its own saves are read again as part of the save. */
  const isOwnChange = useRef(false);

  const { loaded, reload } = value;
  const type = loaded?.info.type ?? '';
  const stored = useDraftRecord(target)?.draft;
  const draft = useMemo(() => stored ?? emptyDraft(type), [stored, type]);
  const entries = useMemo(() => (loaded?.value ? loadedEntries(loaded.value) : []), [loaded]);
  const problem = draftProblem(draft, target.key, entries);

  const change = (next: RedisKeyDraft) => {
    writes.clearFailure();
    saveDraft(target, next, draftPreview(next, entries, value.hasMore));
  };
  const discard = () => {
    writes.clearFailure();
    dropDrafts([target]);
  };
  const discardAndReload = () => {
    discard();
    void reload();
  };

  /** Saves the draft as the store has it: a cell that was open is in there only now. */
  const save = async () => {
    const current = draftRecord(target)?.draft;
    if (isSaving || !current || changeCount(current) === 0) return;
    if (draftProblem(current, target.key, entries)) return;
    setIsSaving(true);
    isOwnChange.current = true;
    try {
      const request = draftSaveRequest(current, target);
      const { ok } = await writes.saveKey(request);
      if (!ok) return;
      const { connectionId, database, key: previousKey } = target;
      const key = request.newKey === undefined ? previousKey : redisBytesFromBase64(request.newKey);
      announceKeyChange({ connectionId, database, kind: 'saved', key, previousKey });
      // The draft goes when the saved value is there, so that the old one does not show in between.
      if (key === previousKey) await reload();
      dropDrafts([target]);
    } finally {
      isOwnChange.current = false;
      setIsSaving(false);
    }
  };

  const handleChange = useEffectEvent(
    (changed: Parameters<Parameters<typeof onKeyChange>[0]>[0]) => {
      const isHere =
        changed.kind === 'saved' &&
        changed.connectionId === target.connectionId &&
        changed.database === target.database &&
        changed.key.bytes === target.key.bytes;
      if (isHere && !isOwnChange.current) void reload();
    }
  );
  useEffect(() => onKeyChange(changed => handleChange(changed)), []);

  const failure: RedisWriteFailure | null = writes.failure;
  return {
    value,
    entries,
    draft,
    problem,
    isSaving,
    failure,
    change,
    discard,
    discardAndReload,
    save
  };
}

export type RedisKeyDetailState = ReturnType<typeof useRedisKeyDetail>;
