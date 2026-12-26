// ──────────────────────────────────────────────
// The value pane's write actions (R4): which form opens, the confirmations, and what runs on submit. A failure keeps
// the form open with its message; after a conflict the key reloads behind it and the form can only be closed.
// ──────────────────────────────────────────────

import { useCallback, useState } from 'react';
import { hostDialogs } from '@host/renderer/dialogs';
import type { RedisBytes, RedisKeyInfo, RedisValuePage } from '@ext/dialect-redis/shared/redisKeys';
import type { RedisEditOutcome, RedisKeyEdits } from './useRedisKeyEdits';
import type { RedisEditValues } from './RedisEditDialogs';
import {
  addFormFor,
  deleteEditFor,
  describeEntry,
  editFormFor,
  editFromAddForm,
  editsFromEditForm,
  type RedisCollectionType,
  type RedisEntryForm,
  type RedisValueEntry
} from './redisEntryActions';
import { redisBytesFromBase64, ttlMsToSecondsInput } from './redisEditBytes';

/** An open entry form and what its submit does. */
export interface OpenForm {
  readonly form: RedisEntryForm;
  readonly submit: (values: RedisEditValues) => Promise<RedisEditOutcome>;
  /** A save found that the key changed since this form opened. */
  readonly isOutdated?: boolean;
}

const NOTHING_CHANGED: RedisEditOutcome = { ok: true };

function isCollection(type: RedisValuePage['type']): type is RedisCollectionType {
  return (
    type === 'hash' || type === 'list' || type === 'set' || type === 'zset' || type === 'stream'
  );
}

export interface ValuePaneActionsInput {
  readonly selectedKey: RedisBytes;
  readonly info: RedisKeyInfo | null;
  readonly value: RedisValuePage | null;
  readonly edits: RedisKeyEdits | undefined;
  readonly onReload: () => void;
  readonly onKeyRenamed?: (key: RedisBytes) => void;
  readonly onKeyDeleted?: () => void;
}

export function useValuePaneActions({
  selectedKey,
  info,
  value,
  edits,
  onReload,
  onKeyRenamed,
  onKeyDeleted
}: ValuePaneActionsInput) {
  const [openForm, setOpenForm] = useState<OpenForm | null>(null);
  const key = selectedKey.bytes;

  /** Runs edits in order, stopping at the first failure; a conflict reloads the key (its message stays shown). */
  const applyEdits = useCallback(
    async (list: readonly Parameters<RedisKeyEdits['editValue']>[1][]) => {
      if (!edits) return NOTHING_CHANGED;
      for (const edit of list) {
        const outcome = await edits.editValue(key, edit);
        if (!outcome.ok) {
          if (outcome.code === 'REDIS_CONFLICT') onReload();
          return outcome;
        }
      }
      if (list.length > 0) onReload();
      return NOTHING_CHANGED;
    },
    [edits, key, onReload]
  );

  const submitForm = useCallback(
    async (values: RedisEditValues) => {
      if (!openForm || openForm.isOutdated) return;
      const outcome = await openForm.submit(values);
      // The form may have been closed, or another one opened, while this one was saving.
      const settle = (next: OpenForm | null) =>
        setOpenForm(current => (current === openForm ? next : current));
      if (outcome.ok) settle(null);
      else if (outcome.code === 'REDIS_CONFLICT') settle({ ...openForm, isOutdated: true });
    },
    [openForm]
  );

  const closeForm = useCallback(() => {
    setOpenForm(null);
    edits?.clearError();
  }, [edits]);

  const editString = useCallback(() => {
    if (value?.type !== 'string') return;
    edits?.clearError();
    setOpenForm({
      form: {
        title: 'Edit value',
        submitLabel: 'Save',
        fields: [
          { id: 'value', label: 'Value', kind: 'bytes', initial: value.value, multiline: true }
        ]
      },
      submit: values =>
        values.value === value.value.bytes
          ? Promise.resolve(NOTHING_CHANGED)
          : applyEdits([{ kind: 'string.set', value: values.value, expected: value.value.bytes }])
    });
  }, [applyEdits, edits, value]);

  const editEntry = useCallback(
    (entry: RedisValueEntry) => {
      const form = editFormFor(entry);
      if (!form) return;
      edits?.clearError();
      setOpenForm({ form, submit: values => applyEdits(editsFromEditForm(entry, values)) });
    },
    [applyEdits, edits]
  );

  const addEntry = useCallback(() => {
    if (!value || !isCollection(value.type)) return;
    const type = value.type;
    edits?.clearError();
    setOpenForm({
      form: addFormFor(type),
      submit: values => applyEdits([editFromAddForm(type, values)])
    });
  }, [applyEdits, edits, value]);

  const deleteEntry = useCallback(
    async (entry: RedisValueEntry) => {
      const ok = await hostDialogs.confirm({
        title: 'Delete this entry?',
        message: `Delete ${describeEntry(entry)} from this key?`,
        confirmText: 'Delete',
        isDangerous: true
      });
      if (!ok) return;
      const outcome = await applyEdits([deleteEditFor(entry)]);
      // Without its last entry a key is gone (only a stream stays), so the key list should drop it.
      if (outcome.ok && info?.length === '1' && info.type !== 'stream') onKeyDeleted?.();
    },
    [applyEdits, info, onKeyDeleted]
  );

  const changeTtl = useCallback(() => {
    if (!edits || !info) return;
    edits.clearError();
    setOpenForm({
      form: {
        title: 'Set TTL',
        submitLabel: 'Save',
        fields: [
          {
            id: 'ttl',
            label: 'Seconds until this key expires. Leave it empty to remove the expiry.',
            kind: 'ttl',
            initial: ttlMsToSecondsInput(info.ttlMs)
          }
        ]
      },
      submit: async values => {
        const outcome = await edits.setTtl(key, values.ttl === '' ? null : values.ttl);
        if (outcome.ok || outcome.code === 'REDIS_CONFLICT') onReload();
        return outcome;
      }
    });
  }, [edits, info, key, onReload]);

  const renameKey = useCallback(() => {
    if (!edits) return;
    edits.clearError();
    setOpenForm({
      form: {
        title: 'Rename key',
        submitLabel: 'Rename',
        fields: [{ id: 'name', label: 'New name', kind: 'bytes', initial: selectedKey }]
      },
      submit: async values => {
        const newKey = values.name;
        if (newKey === key) return NOTHING_CHANGED;
        if (newKey === '') return { ok: false, message: 'A key needs a name.' };
        let outcome = await edits.renameKey(key, newKey);
        if (!outcome.ok && outcome.code === 'REDIS_EXISTS') {
          const replace = await hostDialogs.confirm({
            title: 'Replace the existing key?',
            message: `A key named "${redisBytesFromBase64(newKey).display}" already exists. Replace it with this one?`,
            confirmText: 'Replace',
            isDangerous: true
          });
          if (!replace) return outcome;
          outcome = await edits.renameKey(key, newKey, true);
        }
        if (outcome.ok) onKeyRenamed?.(redisBytesFromBase64(newKey));
        return outcome;
      }
    });
  }, [edits, key, onKeyRenamed, selectedKey]);

  const deleteKey = useCallback(async () => {
    if (!edits) return;
    const ok = await hostDialogs.confirm({
      title: 'Delete this key?',
      message: `Delete "${selectedKey.display}" and its value? This cannot be undone.`,
      confirmText: 'Delete',
      isDangerous: true
    });
    if (!ok) return;
    const outcome = await edits.deleteKey(key);
    if (outcome.ok) onKeyDeleted?.();
  }, [edits, key, onKeyDeleted, selectedKey.display]);

  return {
    openForm,
    submitForm,
    closeForm,
    editString,
    editEntry,
    addEntry,
    deleteEntry,
    changeTtl,
    renameKey,
    deleteKey
  };
}
