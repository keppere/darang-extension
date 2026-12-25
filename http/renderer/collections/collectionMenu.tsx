import { Copy, ExternalLink, FolderPlus, Pencil, Plus, Trash2 } from 'lucide-react';
import type { MenuItem } from '@host/renderer/ui';
import type { HttpItem } from '@ext/http/shared/collection.types';
import { isRenamable } from '@ext/http/shared/collectionEdits';
import { addItem, askToDelete, askToRename, duplicate, shift } from './collectionActions';
import { openRequestTab } from './collectionTabs';
import { collectionTransferItems, curlItems } from '../transfer/transferMenu';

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
  if (!item) return [...adding, { divider: true }, ...collectionTransferItems(collectionId)];
  const opening: MenuItem[] =
    item.kind === 'request'
      ? [
          {
            label: 'Open in Own Tab',
            icon: <ExternalLink size={13} />,
            onClick: () => openRequestTab(collectionId, item.id)
          },
          ...curlItems(collectionId, item.id),
          { divider: true }
        ]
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
