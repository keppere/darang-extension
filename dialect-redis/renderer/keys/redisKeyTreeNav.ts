import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import type { KeyTreeRow } from '@ext/dialect-redis/shared/redisKeyTree';

/** What a key press does in the key tree. */
export type KeyTreeAction =
  | { readonly kind: 'move'; readonly index: number }
  | { readonly kind: 'toggle'; readonly path: string }
  | { readonly kind: 'select'; readonly key: RedisBytes };

/** The tree-view keys: arrows, Home, End, Enter and Space, from the row at `index`. Null: the tree does not use it. */
export function keyTreeAction(
  rows: readonly KeyTreeRow[],
  index: number,
  pressed: string
): KeyTreeAction | null {
  const row = rows[index];
  if (!row) return null;
  const move = (to: number): KeyTreeAction => ({
    kind: 'move',
    index: Math.min(Math.max(to, 0), rows.length - 1)
  });
  switch (pressed) {
    case 'ArrowDown':
      return move(index + 1);
    case 'ArrowUp':
      return move(index - 1);
    case 'Home':
      return move(0);
    case 'End':
      return move(rows.length - 1);
    case 'ArrowRight':
      if (row.kind !== 'folder') return null;
      return row.isExpanded ? move(index + 1) : { kind: 'toggle', path: row.path };
    case 'ArrowLeft': {
      if (row.kind === 'folder' && row.isExpanded) return { kind: 'toggle', path: row.path };
      let parent = index - 1;
      while (parent >= 0 && rows[parent].depth >= row.depth) parent--;
      return parent < 0 ? null : move(parent);
    }
    case 'Enter':
    case ' ':
      return row.kind === 'folder'
        ? { kind: 'toggle', path: row.path }
        : { kind: 'select', key: row.key };
    default:
      return null;
  }
}
