import { useMemo, useState } from 'react';
import { useScopedCloudDocuments } from '@host/renderer/cloudDocuments';
import { Select } from '@host/renderer/ui';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { DEFAULT_COLLECTION_NAME } from '@ext/http/shared/singleRequests';
import { isScratch } from '../collections/collections.store';
import { readDefaultCollection } from '../single/defaultCollection';
import { moveRequestTo, moveRequestToNew } from '../single/moveRequest';
import type { RequestRef } from './sends.store';

const NEW = 'new';
const DEFAULT = 'default';

/** For a request that is in no collection of the user's: puts it into one. */
export function SaveToCollection({ requestRef }: { requestRef: RequestRef }) {
  const documents = useScopedCloudDocuments();
  const collections = useMemo(
    () =>
      documents
        .filter(
          document =>
            document.type === COLLECTION_TYPE && readDefaultCollection(document) === undefined
        )
        .sort((a, b) => a.name.localeCompare(b.name)),
    [documents]
  );
  const [isSaving, setIsSaving] = useState(false);

  const save = async (target: string) => {
    setIsSaving(true);
    try {
      if (target === NEW) await moveRequestToNew(requestRef);
      else await moveRequestTo(requestRef, target === DEFAULT ? undefined : target);
    } finally {
      setIsSaving(false);
    }
  };
  return (
    <div className="w-52 shrink-0">
      <Select
        size="sm"
        aria-label="Save to a collection"
        data-testid="http-save-to-collection"
        disabled={isSaving}
        value=""
        placeholder="Save to a collection…"
        options={[
          ...(isScratch(requestRef.collectionId)
            ? [{ value: DEFAULT, label: `${DEFAULT_COLLECTION_NAME}, in no collection` }]
            : []),
          ...collections.map(({ id, name }) => ({ value: id, label: name })),
          { value: NEW, label: 'New collection…', isSetApart: true }
        ]}
        onChange={event => void save(event.target.value)}
      />
    </div>
  );
}
