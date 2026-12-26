import { FolderPlus, History, Play, Plus, Server, Settings2 } from 'lucide-react';
import {
  documentChangeItems,
  getCloudSyncState,
  isCloudDocumentDeletedHere,
  useCloudDocumentById,
  useScopedCloudDocuments
} from '@host/renderer/cloudDocuments';
import type { SidebarSectionDef } from '@host/renderer/sidebarSections';
import { openTab } from '@host/renderer/tabs';
import type { MenuItem } from '@host/renderer/ui';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { WHOLE_COLLECTION } from '@ext/http/shared/collectionTree';
import { useEnvironmentsStore } from '../environments.store';
import { addFolderHere, addRequestHere } from '../collections/collectionActions';
import { showInCollection } from '../collections/collectionTabs';
import { useCollectionView } from '../collections/collectionViews.store';
import { openHistoryTab } from '../history/openHistoryTab';
import { ApiClientIcon } from '../icons';
import { openMockTab } from '../mock/mockTabs';
import { openRunTab } from '../run/runTabs';
import { collectionTransferItems } from '../transfer/transferMenu';
import { collectionTitle, isDefaultCollection } from '../single/defaultCollection';
import { closeCollection } from './closeCollection';
import { COLLECTION_SECTION_PREFIX } from './collectionSection';
import { CollectionSidebarRows } from './CollectionSidebarRows';

const nameOf = (collectionId: string): string | undefined =>
  getCloudSyncState().documents.find(({ id }) => id === collectionId)?.name;

const SectionIcon = ({ width = 16 }: { width?: number }) => <ApiClientIcon size={width} />;

const openItems = (collectionId: string): MenuItem[] => [
  {
    label: 'New Request',
    icon: <Plus size={13} />,
    onClick: () => addRequestHere(collectionId, WHOLE_COLLECTION)
  },
  {
    label: 'New Folder',
    icon: <FolderPlus size={13} />,
    onClick: () => {
      addFolderHere(collectionId, WHOLE_COLLECTION);
      showInCollection(collectionId);
    }
  },
  { label: 'Run…', icon: <Play size={13} />, onClick: () => openRunTab(collectionId) },
  { label: 'Mock Server', icon: <Server size={13} />, onClick: () => openMockTab(collectionId) }
];

const menuItems = (collectionId: string): MenuItem[] => {
  const name = nameOf(collectionId) ?? 'Collection';
  return [
    {
      label: 'History',
      icon: <History size={13} />,
      onClick: () => openHistoryTab({ id: collectionId, name })
    },
    {
      label: 'Collection Settings',
      icon: <Settings2 size={13} />,
      onClick: () => showInCollection(collectionId)
    },
    { divider: true },
    ...collectionTransferItems(collectionId),
    ...(isDefaultCollection(collectionId)
      ? []
      : [
          { divider: true },
          ...documentChangeItems({ id: collectionId, name, kind: COLLECTION_TYPE })
        ])
  ];
};

/** One section in the sidebar per open collection, with everything that is open of it. */
export const collectionSidebarSection: SidebarSectionDef = {
  prefix: COLLECTION_SECTION_PREFIX,
  kindLabel: 'Collection',
  closeLabel: 'this collection',
  useHeader(collectionId) {
    const document = useCloudDocumentById(collectionId);
    const { environmentId } = useCollectionView(collectionId);
    const documents = useScopedCloudDocuments();
    const environment = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId));
    return {
      name: document ? collectionTitle(document, documents) : 'Collection',
      detail: environment?.name ?? '',
      environment: environment?.environment,
      Icon: SectionIcon,
      exists: document !== undefined
    };
  },
  openItems,
  menuItems,
  close: closeCollection,
  ensureOwnTab(collectionId) {
    if (isCloudDocumentDeletedHere(collectionId)) return;
    openTab(
      COLLECTION_TYPE,
      { docId: collectionId },
      { title: nameOf(collectionId) ?? 'Collection' }
    );
  },
  Rows: CollectionSidebarRows
};
