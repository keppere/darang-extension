import { Copy, ExternalLink, Pencil, Trash2 } from 'lucide-react';
import type { HomeDocumentContent, HomeDocumentEntry } from '@host/renderer/documentKinds';
import { hostDialogs } from '@host/renderer/uiState';
import type { CloudDocument } from '@shared/types/document.types';
import type { HttpRequestItem } from '@ext/http/shared/collection.types';
import { methodLabelOf } from '@ext/http/shared/socketRequest';
import { shownUrl } from '@ext/http/shared/urlParams';
import { askToDelete, askToRename } from '../collections/collectionActions';
import { openRequestTab } from '../collections/collectionTabs';
import { MethodLabel } from '../collections/MethodLabel';
import { openScratchTab, storedScratchIds } from '../request/scratch';
import { copyText } from '../response/copyText';
import { defaultCollectionsOf, readDefaultCollection } from '../single/defaultCollection';
import { moveToCollectionItem } from '../single/moveMenu';
import { deleteOldRequest, scratchRequest } from '../single/moveOldRequests';

const ICON_PX = 13;

const iconOf = ({ request }: HttpRequestItem) => <MethodLabel method={methodLabelOf(request)} />;

function savedEntry(collectionId: string, item: HttpRequestItem): HomeDocumentEntry {
  const url = shownUrl(item.request);
  const open = () => openRequestTab(collectionId, item.id);
  const remove = () => void askToDelete(collectionId, item);
  return {
    id: `${collectionId}/${item.id}`,
    name: item.name,
    detail: `${methodLabelOf(item.request)} ${url}`,
    icon: iconOf(item),
    open,
    remove,
    menu: () => [
      { label: 'Open', icon: <ExternalLink size={ICON_PX} />, onClick: open },
      { label: 'Copy URL', icon: <Copy size={ICON_PX} />, onClick: () => void copyText(url) },
      { divider: true },
      {
        label: 'Rename…',
        icon: <Pencil size={ICON_PX} />,
        onClick: () => void askToRename(collectionId, item)
      },
      moveToCollectionItem({ collectionId, requestId: item.id }),
      { divider: true },
      { label: 'Delete…', icon: <Trash2 size={ICON_PX} />, danger: true, onClick: remove }
    ]
  };
}

/** One that still is where such requests used to be kept: it holds a credential, and does not sync until that is a secret. */
function oldEntry(collectionId: string): HomeDocumentEntry[] {
  const item = scratchRequest(collectionId);
  if (!item) return [];
  const open = () => openScratchTab(collectionId, item.id, item.name);
  const remove = async () => {
    const isConfirmed = await hostDialogs.confirm({
      title: `Delete ${item.name}?`,
      message: `"${item.name}" will be deleted. This cannot be undone.`,
      confirmText: 'Delete',
      isDangerous: true
    });
    if (isConfirmed) await deleteOldRequest(collectionId);
  };
  return [
    {
      id: collectionId,
      name: item.name,
      detail: 'On this device only, since it holds a password or key',
      icon: iconOf(item),
      open,
      remove: () => void remove(),
      menu: () => [
        { label: 'Open', icon: <ExternalLink size={ICON_PX} />, onClick: open },
        moveToCollectionItem({ collectionId, requestId: item.id }),
        { divider: true },
        {
          label: 'Delete…',
          icon: <Trash2 size={ICON_PX} />,
          danger: true,
          onClick: () => void remove()
        }
      ]
    }
  ];
}

/** The requests in no collection are files of their own on Home, and the collection that holds them is not shown. */
export function singleRequests(documents: readonly CloudDocument[]): HomeDocumentContent {
  const defaults = defaultCollectionsOf(documents);
  return {
    hiddenIds: new Set(defaults.map(({ id }) => id)),
    entries: [
      ...defaults.flatMap(document =>
        (readDefaultCollection(document)?.items ?? []).flatMap(item =>
          item.kind === 'request' ? [savedEntry(document.id, item)] : []
        )
      ),
      ...storedScratchIds().flatMap(oldEntry)
    ]
  };
}
