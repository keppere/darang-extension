import type { CollectionTreeRow } from '@ext/http/shared/collectionTree';
import type { Shift } from '@ext/http/shared/collectionEdits';

/** What a key does in the tree. */
export type TreeCommand =
  /** Without a row, the collection itself, which is above them all. */
  | { kind: 'select'; row: CollectionTreeRow | undefined }
  | { kind: 'expand' | 'collapse' | 'open' | 'rename' | 'delete' | 'menu'; row: CollectionTreeRow }
  | { kind: 'shift'; row: CollectionTreeRow; direction: Shift };

interface TreeKey {
  key: string;
  altKey: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

const SHIFTS: Record<string, Shift> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowRight: 'in',
  ArrowLeft: 'out'
};

export const isMenuKey = ({ key, shiftKey }: Pick<TreeKey, 'key' | 'shiftKey'>): boolean =>
  key === 'ContextMenu' || (key === 'F10' && shiftKey);

/** The arrows walk the tree as in any other; with Alt they move the item. Undefined: the key is not the tree's. */
export function treeCommand(
  rows: readonly CollectionTreeRow[],
  selectedId: string | undefined,
  pressed: TreeKey
): TreeCommand | undefined {
  const { key, altKey, ctrlKey, metaKey } = pressed;
  if (ctrlKey || metaKey) return undefined;
  const index = rows.findIndex(({ item }) => item.id === selectedId);
  const row = rows[index];
  if (altKey) {
    const direction = SHIFTS[key];
    return row && direction ? { kind: 'shift', row, direction } : undefined;
  }
  const select = (to: number): TreeCommand => ({
    kind: 'select',
    row: rows[Math.min(to, rows.length - 1)]
  });
  switch (key) {
    case 'ArrowDown':
      return select(index + 1);
    case 'ArrowUp':
      return select(index - 1);
    case 'Home':
      return select(-1);
    case 'End':
      return select(rows.length - 1);
  }
  if (!row) return key === 'ArrowRight' && rows.length > 0 ? select(0) : undefined;
  if (isMenuKey(pressed)) return { kind: 'menu', row };
  switch (key) {
    case 'ArrowRight':
      if (row.item.kind === 'request' || !row.hasChildren) return undefined;
      return row.isExpanded ? select(index + 1) : { kind: 'expand', row };
    case 'ArrowLeft': {
      if (row.isExpanded && row.hasChildren) return { kind: 'collapse', row };
      return select(rows.findIndex(({ item }) => item.id === row.item.parentId));
    }
    case 'Enter':
      return { kind: 'open', row };
    case 'F2':
      return { kind: 'rename', row };
    case 'Delete':
      return { kind: 'delete', row };
    default:
      return undefined;
  }
}
