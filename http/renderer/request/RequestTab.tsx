import { Button } from '@host/renderer/ui';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { CollectionGate } from '../collections/CollectionGate';
import { isScratch } from '../collections/collections.store';
import { showInCollection } from '../collections/collectionTabs';
import { EnvironmentPicker } from '../collections/EnvironmentPicker';
import { TransferButton } from '../transfer/TransferButton';
import { requestCopyItems } from '../transfer/transferMenu';
import { RequestPane } from './RequestPane';
import { SaveToCollection } from './SaveToCollection';

/** A request in a tab of its own, under the name of its collection. */
export function RequestTab({
  payload: { collectionId, requestId }
}: Pick<TabViewProps<'http-request'>, 'payload'>) {
  return (
    <CollectionGate collectionId={collectionId}>
      {({ name, collection }) => (
        <>
          <div className="border-border-subtle flex shrink-0 flex-wrap items-center justify-between gap-2 border-b p-2">
            {isScratch(collectionId) ? (
              <SaveToCollection requestRef={{ collectionId, requestId }} />
            ) : (
              <div className="flex min-w-0 items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  title="Show in the collection"
                  className="min-w-0"
                  onClick={() => showInCollection(collectionId, requestId)}
                >
                  <span className="truncate">{name}</span>
                </Button>
                {collection.isDefault && (
                  <SaveToCollection requestRef={{ collectionId, requestId }} />
                )}
              </div>
            )}
            <div className="flex shrink-0 items-center gap-2">
              <TransferButton
                label="Copy request"
                items={() => requestCopyItems(collectionId, requestId)}
              />
              <div className="w-48">
                <EnvironmentPicker collectionId={collectionId} />
              </div>
            </div>
          </div>
          <RequestPane collectionId={collectionId} requestId={requestId} />
        </>
      )}
    </CollectionGate>
  );
}
