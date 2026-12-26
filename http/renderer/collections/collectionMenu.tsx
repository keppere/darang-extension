import {
  Copy,
  ExternalLink,
  FolderPlus,
  PanelLeft,
  Pencil,
  Play,
  Plus,
  Server,
  Settings,
  Trash2
} from 'lucide-react';
import type { MenuItem } from '@host/renderer/ui';
import type { HttpItem } from '@ext/http/shared/collection.types';
import { isRenamable } from '@ext/http/shared/collectionEdits';
import { WHOLE_COLLECTION } from '@ext/http/shared/collectionTree';
import {
  addFolderHere,
  addRequestHere,
  askToDelete,
  askToRename,
  duplicate,
  shift
} from './collectionActions';
import { openRequestTab, showInCollection } from './collectionTabs';
import { openMockTab } from '../mock/mockTabs';
import { openRunTab } from '../run/runTabs';
import { collectionTransferItems, requestCopyItems } from '../transfer/transferMenu';
import { isDefaultCollection } from '../single/defaultCollection';
import { moveToCollectionItem } from '../single/moveMenu';
import { getOpenCollection } from './collections.store';
import { EMPTY_SIDEBAR_VIEW, getCollectionView } from './collectionViews.store';
import { closeInSidebar, isAllInSidebar, showInSidebar } from '../sidebar/sidebarTree';

/** The menu of an item of the tree, or of the collection itself. */
export function collectionMenu(collectionId: string, item?: HttpItem): MenuItem[] {
  // An empty id is near nothing: the new item goes to the top level.
  const nearId = item?.id ?? '';
  const adding: MenuItem[] = [
    {
      label: 'New Request',
      icon: <Plus size={13} />,
      onClick: () => addRequestHere(collectionId, nearId)
    },
    {
      label: 'New Folder',
      icon: <FolderPlus size={13} />,
      onClick: () => addFolderHere(collectionId, nearId)
    }
  ];
  const settings: MenuItem = {
    label: item ? 'Folder Settings' : 'Collection Settings',
    icon: <Settings size={13} />,
    onClick: () => showInCollection(collectionId, item?.id)
  };
  const sidebarId = item?.id ?? WHOLE_COLLECTION;
  const collection = getOpenCollection(collectionId)?.collection;
  const { sidebar = EMPTY_SIDEBAR_VIEW } = getCollectionView(collectionId);
  const isInSidebar = collection !== undefined && isAllInSidebar(collection, sidebar, sidebarId);
  const inSidebar: MenuItem = {
    label: isInSidebar ? 'Hide from Sidebar' : 'Show in Sidebar',
    icon: <PanelLeft size={13} />,
    onClick: () => (isInSidebar ? closeInSidebar : showInSidebar)(collectionId, sidebarId)
  };
  const running: MenuItem = {
    label: 'Run…',
    icon: <Play size={13} />,
    onClick: () => openRunTab(collectionId, item?.id)
  };
  if (!item)
    return [
      running,
      {
        label: 'Mock Server',
        icon: <Server size={13} />,
        onClick: () => openMockTab(collectionId)
      },
      { divider: true },
      ...adding,
      { divider: true },
      ...collectionTransferItems(collectionId),
      { divider: true },
      inSidebar,
      settings
    ];
  const opening: MenuItem[] =
    item.kind === 'request'
      ? [
          {
            label: 'Open',
            icon: <ExternalLink size={13} />,
            onClick: () => openRequestTab(collectionId, item.id)
          },
          ...requestCopyItems(collectionId, item.id),
          { divider: true }
        ]
      : item.kind === 'folder'
        ? [running, inSidebar, settings, { divider: true }]
        : [];
  return [
    ...opening,
    ...adding,
    { divider: true },
    {
      label: 'Rename…',
      icon: <Pencil size={13} />,
      disabled: !isRenamable(item),
      onClick: () => void askToRename(collectionId, item)
    },
    {
      label: 'Duplicate',
      icon: <Copy size={13} />,
      onClick: () => duplicate(collectionId, item)
    },
    ...(item.kind === 'request' && isDefaultCollection(collectionId)
      ? [moveToCollectionItem({ collectionId, requestId: item.id })]
      : []),
    {
      label: 'Move',
      children: [
        { label: 'Up', onClick: () => shift(collectionId, item.id, 'up') },
        { label: 'Down', onClick: () => shift(collectionId, item.id, 'down') },
        { label: 'Into the Folder Above', onClick: () => shift(collectionId, item.id, 'in') },
        { label: 'Out of Its Folder', onClick: () => shift(collectionId, item.id, 'out') }
      ]
    },
    { divider: true },
    {
      label: 'Delete…',
      icon: <Trash2 size={13} />,
      danger: true,
      onClick: () => void askToDelete(collectionId, item)
    }
  ];
}
