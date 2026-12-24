/** What the arrow keys need of a row in the Tree view. */
export interface TreeRow {
  readonly id: string;
  readonly parentId?: string;
  readonly toggle?: 'open' | 'closed';
}

export type TreeKeyResult =
  | { readonly kind: 'select'; readonly id: string }
  | { readonly kind: 'toggle'; readonly id: string };

/** What a key does in a tree, as in every file explorer; undefined for a key that is not the tree's. */
export function treeKey(
  key: string,
  rows: readonly TreeRow[],
  selectedId: string | undefined
): TreeKeyResult | undefined {
  const at = rows.findIndex(row => row.id === selectedId);
  const row = at === -1 ? undefined : rows[at];
  const select = (target: TreeRow | undefined): TreeKeyResult | undefined =>
    target && { kind: 'select', id: target.id };
  switch (key) {
    case 'ArrowDown':
      return select(rows[at + 1] ?? row);
    case 'ArrowUp':
      return select(rows[at - 1] ?? rows[0]);
    case 'Home':
      return select(rows[0]);
    case 'End':
      return select(rows.at(-1));
    case 'ArrowRight':
      if (row?.toggle === 'closed') return { kind: 'toggle', id: row.id };
      return select(row?.toggle === 'open' ? rows[at + 1] : row);
    case 'ArrowLeft':
      if (row?.toggle === 'open') return { kind: 'toggle', id: row.id };
      return select(rows.find(other => other.id === row?.parentId) ?? row);
    case 'Enter':
    case ' ':
      return row?.toggle && { kind: 'toggle', id: row.id };
    default:
      return undefined;
  }
}
