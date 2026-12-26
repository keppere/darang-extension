import type { HttpCollection } from '@ext/http/shared/collection.types';
import { ancestorIds, subtreeIds } from '@ext/http/shared/collectionEdits';
import { WHOLE_COLLECTION, type SidebarView } from '@ext/http/shared/collectionTree';
import { getOpenCollection } from '../collections/collections.store';
import { closeRequestTabs } from '../collections/collectionTabs';
import {
  changeSidebar,
  EMPTY_SIDEBAR_VIEW,
  getCollectionView
} from '../collections/collectionViews.store';

const sidebarOf = (collectionId: string): SidebarView =>
  getCollectionView(collectionId).sidebar ?? EMPTY_SIDEBAR_VIEW;

const idsIn = ({ items }: HttpCollection, id: string): Set<string> =>
  id === WHOLE_COLLECTION
    ? new Set([WHOLE_COLLECTION, ...items.map(item => item.id)])
    : subtreeIds(items, id);

/** Whether a folder, or `WHOLE_COLLECTION`, is listed with everything in it, by itself or with what it is in. */
export function isAllInSidebar(
  collection: HttpCollection,
  { shownIds, hiddenIds }: SidebarView,
  id: string
): boolean {
  const fromOutside =
    id === WHOLE_COLLECTION ? [] : [...[...ancestorIds(collection, id)].reverse(), id];
  const isShown = fromOutside.reduce(
    (isInShown, itemId) => shownIds.includes(itemId) || (isInShown && !hiddenIds.includes(itemId)),
    shownIds.includes(WHOLE_COLLECTION)
  );
  if (!isShown) return false;
  if (hiddenIds.length === 0) return true;
  const inside = idsIn(collection, id);
  return !hiddenIds.some(hiddenId => inside.has(hiddenId));
}

/** Lists a folder, or `WHOLE_COLLECTION`, with everything in it, also what was closed there before. */
export function showInSidebar(collectionId: string, id: string): void {
  const collection = getOpenCollection(collectionId)?.collection;
  if (!collection) return;
  const { shownIds, foldedIds, hiddenIds } = sidebarOf(collectionId);
  const inside = idsIn(collection, id);
  changeSidebar(collectionId, {
    shownIds: [...shownIds.filter(shownId => shownId !== id), id],
    foldedIds: foldedIds.filter(foldedId => foldedId !== id),
    hiddenIds: hiddenIds.filter(hiddenId => !inside.has(hiddenId))
  });
}

/** Takes a folder, or `WHOLE_COLLECTION`, out of the sidebar and closes the tabs of its requests. */
export function closeInSidebar(collectionId: string, id: string): void {
  const collection = getOpenCollection(collectionId)?.collection;
  if (!collection) return;
  const { shownIds, hiddenIds } = sidebarOf(collectionId);
  const inside = idsIn(collection, id);
  const stillShown = shownIds.filter(shownId => !inside.has(shownId));
  const stillHidden = hiddenIds.filter(hiddenId => !inside.has(hiddenId));
  const around = [WHOLE_COLLECTION, ...ancestorIds(collection, id)];
  const isInShown = around.some(aroundId => stillShown.includes(aroundId));
  changeSidebar(collectionId, {
    shownIds: stillShown,
    hiddenIds: isInShown ? [...stillHidden, id] : stillHidden
  });
  closeRequestTabs(collectionId, inside);
}

/** A request that was closed is no longer listed, also where its folder is. */
export function hideRequest(collectionId: string, requestId: string): void {
  const { shownIds, hiddenIds } = sidebarOf(collectionId);
  // Without a shown folder only open requests are listed. A deleted collection has none, and gets no new view here.
  if (shownIds.length === 0 || hiddenIds.includes(requestId)) return;
  changeSidebar(collectionId, { hiddenIds: [...hiddenIds, requestId] });
}
