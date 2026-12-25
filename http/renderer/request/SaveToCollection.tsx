import { useMemo, useState } from 'react';
import { useCloudDocuments } from '@host/renderer/cloudDocuments';
import { Select } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { saveScratchTo, saveScratchToNew } from './saveScratch';
import type { RequestRef } from './sends.store';

const NEW = 'new';

/** For a request that is in no collection: puts it into one. */
export function SaveToCollection({ requestRef }: { requestRef: RequestRef }) {
  const documents = useCloudDocuments();
  const collections = useMemo(
    () =>
      documents
        .filter(({ type }) => type === COLLECTION_TYPE)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [documents]
  );
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string>();

  const saveNew = async () => {
    const answer = await hostDialogs.prompt({
      title: 'New Collection',
      message: 'Enter a name:',
      promptDefaultValue: 'New collection',
      confirmText: 'Create',
      cancelText: 'Cancel'
    });
    const name = answer?.trim();
    if (name) await saveScratchToNew(requestRef, name);
  };
  const save = async (target: string) => {
    setError(undefined);
    setIsSaving(true);
    try {
      await (target === NEW ? saveNew() : saveScratchTo(requestRef, target));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setIsSaving(false);
    }
  };
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="w-52 shrink-0">
        <Select
          size="sm"
          aria-label="Save to a collection"
          data-testid="http-save-to-collection"
          disabled={isSaving}
          value=""
          options={[
            { value: '', label: 'Save to a collection…', disabled: true },
            { value: NEW, label: 'New collection' },
            ...collections.map(({ id, name }) => ({ value: id, label: name }))
          ]}
          onChange={event => {
            if (event.target.value !== '') void save(event.target.value);
          }}
        />
      </div>
      {error && <span className="text-error truncate text-xs">{error}</span>}
    </div>
  );
}
