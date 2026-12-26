import { methodLabelOf } from './socketRequest';
import type { HttpCollection, HttpItem } from './collection.types';
import { itemsByParent, type MoveTarget } from './collectionEdits';

export interface CollectionTreeRow {
  item: HttpItem;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
}

/** The method, URL and name are what a request is searched by. */
function matches(item: HttpItem, words: readonly string[]): boolean {
  const text = (
    item.kind === 'request'
      ? [item.name, methodLabelOf(item.request), item.request.url]
      : [item.name]
  )
    .join('\n')
    .toLowerCase();
  return words.every(word => text.includes(word));
}

/**
 * The rows the tree shows. A search shows what matches with the folders it is in, opened, and all of a folder that
 * matches itself.
 */
export function collectionTreeRows(
  collection: HttpCollection,
  collapsed: ReadonlySet<string>,
  search = ''
): CollectionTreeRow[] {
  const byParent = itemsByParent(collection.items);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const isSearch = words.length > 0;

  const rowsOf = (
    parentId: string | undefined,
    depth: number,
    isAllShown: boolean
  ): CollectionTreeRow[] =>
    (byParent.get(parentId) ?? []).flatMap((item): CollectionTreeRow[] => {
      const isMatch = isAllShown || matches(item, words);
      const hasChildren = byParent.has(item.id);
      const isExpanded = item.kind !== 'request' && (isSearch || !collapsed.has(item.id));
      const below = isExpanded ? rowsOf(item.id, depth + 1, isMatch) : [];
      if (!isMatch && below.length === 0) return [];
      return [{ item, depth, hasChildren, isExpanded }, ...below];
    });
  return rowsOf(undefined, 0, !isSearch);
}

/**
 * Where an item dropped on a row goes. `ratio` is how far down the row the pointer is, from 0 to 1. What is under an open
 * folder is its content, so the lower edge of that row counts as the folder too.
 */
export function dropTargetOf(
  collection: HttpCollection,
  { item, isExpanded, hasChildren }: CollectionTreeRow,
  ratio: number
): MoveTarget {
  const edge = item.kind === 'folder' ? 0.25 : 0.5;
  if (ratio < edge) return { parentId: item.parentId, beforeId: item.id };
  if (item.kind === 'folder' && (ratio < 1 - edge || (isExpanded && hasChildren))) {
    return { parentId: item.id };
  }
  const siblings = itemsByParent(collection.items).get(item.parentId) ?? [];
  const next = siblings[siblings.findIndex(({ id }) => id === item.id) + 1];
  return { parentId: item.parentId, beforeId: next?.id };
}

/** Stands for the whole collection among the folders that the sidebar shows. */
export const WHOLE_COLLECTION = '';

/** What of the tree is listed in the sidebar, besides the requests that are open. */
export interface SidebarView {
  /** Folders that are listed with what is in them, or `WHOLE_COLLECTION`. */
  readonly shownIds: readonly string[];
  readonly foldedIds: readonly string[];
  /** Requests and folders that were closed inside a shown folder. */
  readonly hiddenIds: readonly string[];
}

/**
 * The rows of the sidebar, in the order of the collection: what is in a shown folder and was not closed there, and each open
 * request that is in a folder. An item brings the folders it is in. An open request at the top level is a plain tab.
 */
export function sidebarTreeRows(
  { items }: HttpCollection,
  { shownIds, foldedIds, hiddenIds }: SidebarView,
  openIds: ReadonlySet<string>
): CollectionTreeRow[] {
  const shown = new Set(shownIds);
  const folded = new Set(foldedIds);
  const hidden = new Set(hiddenIds);
  const byParent = itemsByParent(items);
  const below = (
    parentId: string | undefined,
    depth: number,
    isInShown: boolean
  ): CollectionTreeRow[] =>
    (byParent.get(parentId) ?? []).flatMap((item): CollectionTreeRow[] => {
      const isShown = shown.has(item.id) || (isInShown && !hidden.has(item.id));
      const rows = below(item.id, depth + 1, isShown);
      const isOpen = parentId !== undefined && openIds.has(item.id);
      if (!isShown && !isOpen && rows.length === 0) return [];
      const isExpanded = item.kind !== 'request' && !folded.has(item.id);
      const hasChildren = byParent.has(item.id);
      return [{ item, depth, hasChildren, isExpanded }, ...(isExpanded ? rows : [])];
    });
  return below(undefined, 0, shown.has(WHOLE_COLLECTION));
}
