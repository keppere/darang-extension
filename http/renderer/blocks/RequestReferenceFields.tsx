import { useMemo } from 'react';
import {
  useCloudDocumentById,
  useCloudDocuments,
  useScopedCloudDocuments
} from '@host/renderer/cloudDocuments';
import { Combobox } from '@host/renderer/ui';
import type { RequestReference } from '@ext/http/shared/blocks/requestReference';
import { COLLECTION_TYPE, parseCollection } from '@ext/http/shared/collectionDocument';
import { getCollectionView } from '../collections/collectionViews.store';
import { environmentOption } from '../environmentOption';
import { useEnvironmentsStore } from '../environments.store';

const NONE = '';

export interface RequestReferenceFieldsProps {
  value: RequestReference;
  onChange: (value: RequestReference) => void;
  /** Offers only requests that read, and asks for an environment. */
  isForWidget?: boolean;
}

const canFeed = (method: string): boolean => /^(?:GET|HEAD)$/i.test(method.trim());

/** Chooses a saved request and what it is sent with. What is chosen and is not here stays, until another is. */
export function RequestReferenceFields({
  value,
  onChange,
  isForWidget = false
}: RequestReferenceFieldsProps) {
  const { collectionId, requestId, environmentId } = value;
  const scoped = useScopedCloudDocuments();
  const all = useCloudDocuments();
  const environments = useEnvironmentsStore(s => s.environments);
  const content = useCloudDocumentById(collectionId ?? '')?.content;

  const collections = useMemo(() => {
    const isWanted = new Set(scoped.map(({ id }) => id)).add(collectionId ?? '');
    return all
      .filter(({ id, type }) => type === COLLECTION_TYPE && isWanted.has(id))
      .map(({ id, name }) => ({ value: id, label: name }));
  }, [scoped, all, collectionId]);
  const requests = useMemo(() => {
    const parsed = content === undefined ? undefined : parseCollection(content);
    if (!parsed?.ok) return [];
    return parsed.collection.items.flatMap(item => {
      if (item.kind !== 'request') return [];
      const { method, socket } = item.request;
      const canBeChosen = !socket && (!isForWidget || canFeed(method));
      // One that was chosen before it became a WebSocket still has its name.
      if (!canBeChosen && item.id !== requestId) return [];
      return [{ value: item.id, label: `${socket ? 'WS' : method.toUpperCase()} ${item.name}` }];
    });
  }, [content, isForWidget, requestId]);

  return (
    <div className="grid w-full max-w-xl gap-3" data-testid="http-reference-fields">
      <Combobox
        label="Collection"
        placeholder="Choose a collection"
        options={collections}
        value={collectionId ?? NONE}
        onChange={id => {
          if (id === collectionId) return;
          onChange({
            collectionId: id,
            requestId: undefined,
            environmentId: environmentId ?? getCollectionView(id).environmentId
          });
        }}
      />
      <Combobox
        label="Request"
        placeholder="Choose a request"
        hint={isForWidget ? 'Only requests that read, GET and HEAD, can feed a widget.' : undefined}
        disabled={collectionId === undefined}
        options={requests}
        value={requestId ?? NONE}
        onChange={id => onChange({ ...value, requestId: id })}
      />
      <Combobox
        label="Environment"
        placeholder={isForWidget ? 'Choose an environment' : 'No environment'}
        hint={
          isForWidget
            ? 'The widget sends only to the addresses of this environment, and never asks.'
            : undefined
        }
        options={[
          ...(isForWidget ? [] : [{ value: NONE, label: 'No environment' }]),
          ...environments.map(environmentOption)
        ]}
        value={environmentId ?? NONE}
        onChange={id => onChange({ ...value, environmentId: id === NONE ? undefined : id })}
      />
    </div>
  );
}
