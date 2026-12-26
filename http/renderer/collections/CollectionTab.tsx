import { useState } from 'react';
import { ExternalLink, FolderPlus, History, Play, Plus, Server, Settings } from 'lucide-react';
import { Button, SearchBox } from '@host/renderer/ui';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { findRequest } from '@ext/http/shared/collectionEdits';
import { openHistoryTab } from '../history/openHistoryTab';
import { openMockTab } from '../mock/mockTabs';
import { RequestPane } from '../request/RequestPane';
import { openRunTab } from '../run/runTabs';
import { addItem } from './collectionActions';
import { CollectionGate } from './CollectionGate';
import type { OpenCollection } from './collections.store';
import { openRequestTab } from './collectionTabs';
import { CollectionTree } from './CollectionTree';
import { CollectionSettings } from './CollectionSettings';
import { showSettings, useCollectionView } from './collectionViews.store';
import { EnvironmentPicker } from './EnvironmentPicker';
import { importDropHandlers } from '../transfer/fileDrop';
import { TransferButton } from '../transfer/TransferButton';
import { collectionTransferItems } from '../transfer/transferMenu';

interface CollectionBodyProps {
  collectionId: string;
  entry: OpenCollection;
  isActive: boolean;
}

function CollectionBody({
  collectionId,
  entry: { name, collection },
  isActive
}: CollectionBodyProps) {
  const [search, setSearch] = useState('');
  const { requestId, settingsOf } = useCollectionView(collectionId);
  const request = requestId === undefined ? undefined : findRequest(collection, requestId);
  return (
    <div className="flex min-h-0 flex-1 overflow-x-auto" {...importDropHandlers(collectionId)}>
      <div className="border-border bg-bg-surface flex h-full w-72 min-w-44 shrink flex-col border-r">
        <div className="border-border-subtle flex flex-wrap items-center gap-1 border-b p-2">
          <SearchBox
            className="w-full"
            placeholder="Search requests"
            value={search}
            onChange={setSearch}
          />
          <Button
            variant="icon"
            size="sm"
            title="New request"
            aria-label="New request"
            onClick={() => addItem(collectionId, 'request')}
          >
            <Plus size={14} />
          </Button>
          <Button
            variant="icon"
            size="sm"
            title="New folder"
            aria-label="New folder"
            onClick={() => addItem(collectionId, 'folder')}
          >
            <FolderPlus size={14} />
          </Button>
          <Button
            variant="icon"
            size="sm"
            title="Run the collection"
            aria-label="Run the collection"
            onClick={() => openRunTab(collectionId)}
          >
            <Play size={14} />
          </Button>
          <Button
            variant="icon"
            size="sm"
            title="Mock server"
            aria-label="Mock server"
            onClick={() => openMockTab(collectionId)}
          >
            <Server size={14} />
          </Button>
          <Button
            variant="icon"
            size="sm"
            title="History"
            aria-label="History"
            onClick={() => openHistoryTab({ id: collectionId, name })}
          >
            <History size={14} />
          </Button>
          <TransferButton
            label="Import or export"
            items={() => collectionTransferItems(collectionId)}
          />
          <Button
            variant="icon"
            size="sm"
            title="Collection settings"
            aria-label="Collection settings"
            onClick={() => showSettings(collectionId)}
          >
            <Settings size={14} />
          </Button>
        </div>
        <CollectionTree
          collectionId={collectionId}
          collection={collection}
          search={search}
          isVisible={isActive}
        />
      </div>
      <div className="flex min-w-64 flex-1 flex-col">
        <div className="border-border-subtle flex shrink-0 flex-wrap items-center justify-end gap-2 border-b p-2">
          {request && !settingsOf && (
            <Button
              variant="ghost"
              size="sm"
              icon={<ExternalLink size={13} />}
              onClick={() => openRequestTab(collectionId, request.id)}
            >
              Open in own tab
            </Button>
          )}
          <div className="w-48">
            <EnvironmentPicker collectionId={collectionId} />
          </div>
        </div>
        {settingsOf ? (
          <CollectionSettings
            key={settingsOf.folderId}
            collectionId={collectionId}
            collection={collection}
            folderId={settingsOf.folderId}
          />
        ) : request ? (
          <RequestPane collectionId={collectionId} requestId={request.id} />
        ) : (
          <div className="text-text-muted flex flex-1 items-center justify-center p-6 text-center text-xs">
            {collection.items.length === 0
              ? 'Add a request to start.'
              : 'Select a request to see it here.'}
          </div>
        )}
      </div>
    </div>
  );
}

export function CollectionTab({
  payload: { docId },
  isActive
}: Pick<TabViewProps<'http-collection'>, 'payload' | 'isActive'>) {
  return (
    <CollectionGate collectionId={docId}>
      {entry => <CollectionBody collectionId={docId} entry={entry} isActive={isActive} />}
    </CollectionGate>
  );
}
