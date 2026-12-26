import { describe, expect, it } from 'vitest';
import type { KeyTreeRow } from '@ext/dialect-redis/shared/redisKeyTree';
import { keyTreeAction } from './redisKeyTreeNav';

const folder = (path: string, depth: number, isExpanded: boolean): KeyTreeRow => ({
  kind: 'folder',
  id: `folder:${path}`,
  path,
  name: path,
  isEmptySegment: false,
  depth,
  keyCount: 1,
  isExpanded
});
const key = (name: string, depth: number) =>
  ({
    kind: 'key',
    id: `key:${name}`,
    name,
    depth,
    key: { bytes: name, display: name, isUtf8: true },
    folderPath: ''
  }) satisfies KeyTreeRow;
const last = key('z', 0);
const rows: KeyTreeRow[] = [
  folder('a', 0, true),
  folder('a:b', 1, false),
  key('a:1', 1),
  folder('c', 0, false),
  last
];

describe('keyTreeAction', () => {
  it.each([
    ['ArrowDown', 0, 1],
    ['ArrowDown', 4, 4],
    ['ArrowUp', 1, 0],
    ['ArrowUp', 0, 0],
    ['Home', 3, 0],
    ['End', 0, 4],
    ['ArrowRight', 0, 1],
    ['ArrowLeft', 2, 0],
    ['ArrowLeft', 1, 0]
  ])('%s from row %i moves to row %i', (pressed, from, to) => {
    expect(keyTreeAction(rows, from, pressed)).toEqual({ kind: 'move', index: to });
  });

  it('opens and closes folders, and opens keys', () => {
    expect(keyTreeAction(rows, 1, 'ArrowRight')).toEqual({ kind: 'toggle', path: 'a:b' });
    expect(keyTreeAction(rows, 0, 'ArrowLeft')).toEqual({ kind: 'toggle', path: 'a' });
    expect(keyTreeAction(rows, 3, 'Enter')).toEqual({ kind: 'toggle', path: 'c' });
    expect(keyTreeAction(rows, 4, ' ')).toEqual({ kind: 'select', key: last.key });
  });

  it('leaves other keys, and an empty tree, alone', () => {
    expect(keyTreeAction(rows, 4, 'ArrowRight')).toBeNull();
    expect(keyTreeAction(rows, 3, 'ArrowLeft')).toBeNull();
    expect(keyTreeAction(rows, 0, 'x')).toBeNull();
    expect(keyTreeAction([], 0, 'ArrowDown')).toBeNull();
  });
});
