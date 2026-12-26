import {
  Copy,
  ExternalLink,
  FolderPlus,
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
import { addItem, askToDelete, askToRename, duplicate, shift } from './collectionActions';
import { openRequestTab } from './collectionTabs';
import { openMockTab } from '../mock/mockTabs';
import { openRunTab } from '../run/runTabs';
import { collectionTransferItems, requestCopyItems } from '../transfer/transferMenu';
import { showSettings } from './collectionViews.store';

/** The menu of an item of the tree, or of the collection itself. */
export function collectionMenu(collectionId: string, item?: HttpItem): MenuItem[] {
  // An empty id is near nothing: the new item goes to the top level.
  const nearId = item?.id ?? '';
  const adding: MenuItem[] = [
    {
      label: 'New Request',
      icon: <Plus size={13} />,
      onClick: () => addItem(collectionId, 'request', nearId)
    },
    {
      label: 'New Folder',
      icon: <FolderPlus size={13} />,
      onClick: () => addItem(collectionId, 'folder', nearId)
    }
  ];
  const settings: MenuItem = {
    label: item ? 'Folder Settings' : 'Collection Settings',
    icon: <Settings size={13} />,
    onClick: () => showSettings(collectionId, item?.id)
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
      settings
    ];
  const opening: MenuItem[] =
    item.kind === 'request'
      ? [
          {
            label: 'Open in Own Tab',
            icon: <ExternalLink size={13} />,
            onClick: () => openRequestTab(collectionId, item.id)
          },
          ...requestCopyItems(collectionId, item.id),
          { divider: true }
        ]
      : item.kind === 'folder'
        ? [running, settings, { divider: true }]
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
