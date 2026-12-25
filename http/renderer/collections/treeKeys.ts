import type { CollectionTreeRow } from '@ext/http/shared/collectionTree';
import type { Shift } from '@ext/http/shared/collectionEdits';

/** What a key does in the tree. */
export type TreeCommand =
  | { kind: 'select'; row: CollectionTreeRow }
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

/** The arrows walk the tree as in any other; with Alt they move the item. Undefined: the key is not the tree's. */
export function treeCommand(
  rows: readonly CollectionTreeRow[],
  selectedId: string | undefined,
  { key, altKey, shiftKey, ctrlKey, metaKey }: TreeKey
): TreeCommand | undefined {
  if (ctrlKey || metaKey || rows.length === 0) return undefined;
  const index = rows.findIndex(({ item }) => item.id === selectedId);
  const row = rows[index];
  if (altKey) {
    const direction = SHIFTS[key];
    return row && direction ? { kind: 'shift', row, direction } : undefined;
  }
  const select = (to: number): TreeCommand => ({
    kind: 'select',
    row: rows[Math.min(Math.max(to, 0), rows.length - 1)]
  });
  switch (key) {
    case 'ArrowDown':
      return select(index + 1);
    case 'ArrowUp':
      return select(index === -1 ? rows.length - 1 : index - 1);
    case 'Home':
      return select(0);
    case 'End':
      return select(rows.length - 1);
  }
  if (!row) return undefined;
  switch (key) {
    case 'ArrowRight':
      if (row.item.kind === 'request' || !row.hasChildren) return undefined;
      return row.isExpanded ? select(index + 1) : { kind: 'expand', row };
    case 'ArrowLeft': {
      if (row.isExpanded && row.hasChildren) return { kind: 'collapse', row };
      const parent = rows.findIndex(({ item }) => item.id === row.item.parentId);
      return parent === -1 ? undefined : select(parent);
    }
    case 'Enter':
      return { kind: 'open', row };
    case 'F2':
      return { kind: 'rename', row };
    case 'Delete':
      return { kind: 'delete', row };
    case 'ContextMenu':
      return { kind: 'menu', row };
    case 'F10':
      return shiftKey ? { kind: 'menu', row } : undefined;
    default:
      return undefined;
  }
}
