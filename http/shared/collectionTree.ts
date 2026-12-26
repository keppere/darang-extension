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

/**
 * The rows of what the sidebar shows: the whole tree, or each folder that was chosen, in the order of the collection. A folder
 * inside another one that is shown has its place there, and one that is gone has none.
 */
export function sidebarTreeRows(
  collection: HttpCollection,
  shownIds: readonly string[],
  foldedIds: ReadonlySet<string>
): CollectionTreeRow[] {
  if (shownIds.includes(WHOLE_COLLECTION)) return collectionTreeRows(collection, foldedIds);
  const shown = new Set(shownIds);
  const byParent = itemsByParent(collection.items);
  const below = (
    parentId: string | undefined,
    depth: number,
    isShown: boolean
  ): CollectionTreeRow[] =>
    (byParent.get(parentId) ?? []).flatMap(item => {
      if (!isShown && !shown.has(item.id)) return below(item.id, depth, false);
      const hasChildren = byParent.has(item.id);
      const isExpanded = item.kind !== 'request' && !foldedIds.has(item.id);
      return [
        { item, depth, hasChildren, isExpanded },
        ...(isExpanded ? below(item.id, depth + 1, true) : [])
      ];
    });
  return below(undefined, 0, false);
}
