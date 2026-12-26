import { useState } from 'react';
import { FolderPlus, History, Play, Plus, Server } from 'lucide-react';
import { Button, SearchBox } from '@host/renderer/ui';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { findItem } from '@ext/http/shared/collectionEdits';
import { openHistoryTab } from '../history/openHistoryTab';
import { openMockTab } from '../mock/mockTabs';
import { SplitView } from '../request/SplitView';
import { openRunTab } from '../run/runTabs';
import { importDropHandlers } from '../transfer/fileDrop';
import { TransferButton } from '../transfer/TransferButton';
import { collectionTransferItems } from '../transfer/transferMenu';
import { addFolderHere, addRequestHere } from './collectionActions';
import { CollectionGate } from './CollectionGate';
import type { OpenCollection } from './collections.store';
import { CollectionSettings } from './CollectionSettings';
import { CollectionTree } from './CollectionTree';
import { useCollectionView } from './collectionViews.store';
import { RequestPreview } from './RequestPreview';

const TREE_SHARE = 0.3;

interface CollectionPaneProps {
  collectionId: string;
  entry: OpenCollection;
}

function CollectionToolbar({ collectionId, name }: { collectionId: string; name: string }) {
  const actions = [
    { label: 'New request', Icon: Plus, run: () => addRequestHere(collectionId) },
    { label: 'New folder', Icon: FolderPlus, run: () => addFolderHere(collectionId) },
    { label: 'Run the collection', Icon: Play, run: () => openRunTab(collectionId) },
    { label: 'Mock server', Icon: Server, run: () => openMockTab(collectionId) },
    { label: 'History', Icon: History, run: () => openHistoryTab({ id: collectionId, name }) }
  ];
  return (
    <>
      {actions.map(({ label, Icon, run }) => (
        <Button key={label} variant="icon" size="sm" title={label} aria-label={label} onClick={run}>
          <Icon size={14} />
        </Button>
      ))}
      <TransferButton
        label="Import or export"
        items={() => collectionTransferItems(collectionId)}
      />
    </>
  );
}

function Details({ collectionId, entry: { name, collection } }: CollectionPaneProps) {
  const { selectedId } = useCollectionView(collectionId);
  const item = selectedId === undefined ? undefined : findItem(collection, selectedId);
  switch (item?.kind) {
    case 'request':
      return <RequestPreview collectionId={collectionId} collection={collection} item={item} />;
    case 'unsupported':
      return (
        <p className="text-text-muted p-6 text-center text-xs">
          {item.name} was saved by a later version of Darang, and is kept as it is.
        </p>
      );
    default:
      return (
        <CollectionSettings
          key={item?.id}
          collectionId={collectionId}
          collectionName={name}
          collection={collection}
          folder={item}
        />
      );
  }
}

/** The section's own tab: the tree of a collection, and what is selected in it. A request opens in a tab of its own. */
export function RequestsTab({
  payload: { docId },
  isActive
}: Pick<TabViewProps<'http-collection'>, 'payload' | 'isActive'>) {
  const [search, setSearch] = useState('');
  return (
    <CollectionGate collectionId={docId}>
      {entry => (
        <div className="flex min-h-0 flex-1" {...importDropHandlers(docId)}>
          <SplitView
            label="Resize the requests and their details"
            direction="row"
            initialShare={TREE_SHARE}
            first={
              <div className="bg-bg-surface flex h-full flex-col">
                <div className="border-border-subtle flex flex-wrap items-center gap-1 border-b p-2">
                  <SearchBox
                    className="w-full"
                    placeholder="Search requests"
                    value={search}
                    onChange={setSearch}
                  />
                  <CollectionToolbar collectionId={docId} name={entry.name} />
                </div>
                <CollectionTree
                  collectionId={docId}
                  collectionName={entry.name}
                  collection={entry.collection}
                  search={search}
                  isVisible={isActive}
                />
              </div>
            }
            second={<Details collectionId={docId} entry={entry} />}
          />
        </div>
      )}
    </CollectionGate>
  );
}
