// ──────────────────────────────────────────────
// Pure O(n) incremental key-tree builder for the Redis key browser.
//
// Keys are grouped by `RedisBytes.display` on a delimiter (`:` by default), while every leaf keeps
// its exact `RedisBytes` and is identified by base64 `bytes`, so duplicate display text stays two
// separate leaves and empty segments stay visible as `(empty)` folders.
// ──────────────────────────────────────────────

import { DEFAULT_REDIS_KEY_DELIMITER } from './redisConfig';
import type { RedisBytes } from './redisKeys';

export const EMPTY_SEGMENT_LABEL = '(empty)';

export interface KeyTreeFolder {
  readonly path: string;
  readonly name: string;
  readonly isEmptySegment: boolean;
  keyCount: number;
  readonly folders: Map<string, KeyTreeFolder>;
  readonly leaves: RedisBytes[];
  sortedFolders?: KeyTreeFolder[];
  sortedLeaves?: RedisBytes[];
}

export interface KeyTreeState {
  readonly delimiter: string;
  readonly root: KeyTreeFolder;
  totalKeys: number;
}

export type KeyTreeRow =
  | {
      readonly kind: 'folder';
      readonly id: string;
      readonly path: string;
      readonly name: string;
      readonly isEmptySegment: boolean;
      readonly depth: number;
      readonly keyCount: number;
      readonly isExpanded: boolean;
    }
  | {
      readonly kind: 'key';
      readonly id: string;
      readonly name: string;
      readonly depth: number;
      readonly key: RedisBytes;
      readonly folderPath: string;
    };

function makeFolder(path: string, segment: string): KeyTreeFolder {
  return {
    path,
    name: segment === '' ? EMPTY_SEGMENT_LABEL : segment,
    isEmptySegment: segment === '',
    keyCount: 0,
    folders: new Map(),
    leaves: []
  };
}

/**
 * Length-prefixed path segment so segments containing `/`, the delimiter, or the literal text
 * `(empty)` never collide with empty segments or each other.
 */
function childFolderPath(parentPath: string, segment: string): string {
  const token = `${segment.length}:${segment}`;
  return parentPath === '' ? token : `${parentPath}/${token}`;
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function effectiveDelimiter(delimiter: string | undefined): string {
  return delimiter && delimiter.length > 0 ? delimiter : DEFAULT_REDIS_KEY_DELIMITER;
}

export function createKeyTree(delimiter?: string): KeyTreeState {
  return {
    delimiter: effectiveDelimiter(delimiter),
    root: makeFolder('', ''),
    totalKeys: 0
  };
}

/** Insert a batch of distinct keys incrementally in O(total segments in `keys`). */
export function appendKeysToTree(tree: KeyTreeState, keys: readonly RedisBytes[]): KeyTreeState {
  if (keys.length === 0) return tree;
  const { delimiter, root } = tree;
  for (const key of keys) {
    const parts = key.display.split(delimiter);
    let current = root;
    current.keyCount += 1;
    const lastIndex = parts.length - 1;
    for (let i = 0; i < lastIndex; i++) {
      const seg = parts[i];
      let next = current.folders.get(seg);
      if (!next) {
        next = makeFolder(childFolderPath(current.path, seg), seg);
        current.folders.set(seg, next);
        current.sortedFolders = undefined;
      }
      next.keyCount += 1;
      current = next;
    }
    current.leaves.push(key);
    current.sortedLeaves = undefined;
    tree.totalKeys += 1;
  }
  return tree;
}

/** Build a fresh tree from a list of distinct keys. */
export function buildKeyTree(keys: readonly RedisBytes[], delimiter?: string): KeyTreeState {
  return appendKeysToTree(createKeyTree(delimiter), keys);
}

function leafName(display: string, delimiter: string): string {
  const lastSep = display.lastIndexOf(delimiter);
  const raw = lastSep === -1 ? display : display.slice(lastSep + delimiter.length);
  return raw === '' ? EMPTY_SEGMENT_LABEL : raw;
}

function getSortedFolders(folder: KeyTreeFolder): KeyTreeFolder[] {
  if (!folder.sortedFolders) {
    folder.sortedFolders = [...folder.folders.values()].sort((a, b) => {
      const byName = compareText(a.name, b.name);
      if (byName !== 0) return byName;
      // Keep an empty segment deterministically ordered beside a literal `(empty)` folder.
      return a.isEmptySegment === b.isEmptySegment ? 0 : a.isEmptySegment ? -1 : 1;
    });
  }
  return folder.sortedFolders;
}

function getSortedLeaves(folder: KeyTreeFolder): RedisBytes[] {
  if (!folder.sortedLeaves) {
    folder.sortedLeaves = [...folder.leaves].sort((a, b) => {
      const byDisplay = compareText(a.display, b.display);
      return byDisplay !== 0 ? byDisplay : compareText(a.bytes, b.bytes);
    });
  }
  return folder.sortedLeaves;
}

/** Flatten visible folders and leaves in depth-first order (folders first, sorted by name). */
export function flattenKeyTree(
  tree: KeyTreeState,
  expandedPaths: ReadonlySet<string>
): KeyTreeRow[] {
  const rows: KeyTreeRow[] = [];
  const { delimiter } = tree;

  function visit(folder: KeyTreeFolder, depth: number): void {
    for (const child of getSortedFolders(folder)) {
      const isExpanded = expandedPaths.has(child.path);
      rows.push({
        kind: 'folder',
        id: `folder:${child.path}`,
        path: child.path,
        name: child.name,
        isEmptySegment: child.isEmptySegment,
        depth,
        keyCount: child.keyCount,
        isExpanded
      });
      if (isExpanded) visit(child, depth + 1);
    }
    for (const key of getSortedLeaves(folder)) {
      rows.push({
        kind: 'key',
        id: `key:${key.bytes}`,
        name: leafName(key.display, delimiter),
        depth,
        key,
        folderPath: folder.path
      });
    }
  }

  visit(tree.root, 0);
  return rows;
}
