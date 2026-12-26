import { ArrowRight, Copy, ExternalLink, Pencil, Trash2 } from 'lucide-react';
import type { HomeDocumentContent, HomeDocumentEntry } from '@host/renderer/documentKinds';
import { hostDialogs } from '@host/renderer/uiState';
import type { CloudDocument } from '@shared/types/document.types';
import type { HttpRequestItem } from '@ext/http/shared/collection.types';
import { methodLabelOf } from '@ext/http/shared/socketRequest';
import { shownUrl } from '@ext/http/shared/urlParams';
import { askToDelete, askToRename } from '../collections/collectionActions';
import { openRequestTab } from '../collections/collectionTabs';
import { methodBadgeColors, methodColor } from '../collections/MethodLabel';
import { openScratchTab, storedScratchIds } from '../request/scratch';
import { copyText } from '../response/copyText';
import { defaultCollectionsOf, readDefaultCollection } from '../single/defaultCollection';
import { moveToCollectionItem } from '../single/moveMenu';
import { secretsInScratch } from '../single/moveRequest';
import { deleteOldRequest, scratchRequest } from '../single/moveOldRequests';

const ICON_PX = 13;

/** What the sheet of paper that Home draws for a file is wide enough for, with air on both sides. */
const MAX_BADGE_CHARS = 6;
const SHORT_METHODS: Readonly<Record<string, string>> = { OPTIONS: 'OPTS' };

const badgeText = (method: string): string =>
  SHORT_METHODS[method] ??
  (method.length > MAX_BADGE_CHARS ? `${method.slice(0, MAX_BADGE_CHARS - 1)}…` : method);

const iconOf = ({ request }: HttpRequestItem) => {
  const method = methodLabelOf(request);
  return (
    <span className="flex flex-col items-center gap-1" title={method}>
      <ArrowRight size={14} className={methodColor(method)} aria-hidden="true" />
      <span
        className={`rounded-sm px-0.5 py-0.5 font-mono text-[8px] leading-none font-bold ${methodBadgeColors(method)}`}
      >
        {badgeText(method)}
      </span>
    </span>
  );
};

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

/** One that still is where such requests used to be kept, since it could not be moved. */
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
      detail:
        secretsInScratch(collectionId).length > 0
          ? 'On this device only, since it holds a password or key'
          : 'On this device only, and not moved yet',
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
