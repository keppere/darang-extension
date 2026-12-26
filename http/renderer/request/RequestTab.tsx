import type { TabViewProps } from '@host/renderer/tabKinds';
import { CollectionGate } from '../collections/CollectionGate';
import { RequestHeader } from './RequestHeader';
import { RequestPane } from './RequestPane';

/** A request in a tab of its own, under the name of its collection. */
export function RequestTab({
  payload: { collectionId, requestId }
}: Pick<TabViewProps<'http-request'>, 'payload'>) {
  return (
    <CollectionGate collectionId={collectionId}>
      {entry => (
        <>
          <RequestHeader requestRef={{ collectionId, requestId }} entry={entry} />
          <RequestPane collectionId={collectionId} requestId={requestId} />
        </>
      )}
    </CollectionGate>
  );
}
