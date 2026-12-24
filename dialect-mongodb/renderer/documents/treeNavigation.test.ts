import { describe, expect, it } from 'vitest';
import { treeKey } from './treeNavigation';

const rows = [
  { id: 'a', toggle: 'open' },
  { id: 'a.0', parentId: 'a' },
  { id: 'a.1', parentId: 'a', toggle: 'closed' },
  { id: 'b' }
] as const;

describe('treeKey', () => {
  it.each([
    ['ArrowDown', undefined, 'a'],
    ['ArrowDown', 'a', 'a.0'],
    ['ArrowDown', 'b', 'b'],
    ['ArrowUp', 'a', 'a'],
    ['ArrowUp', 'b', 'a.1'],
    ['Home', 'b', 'a'],
    ['End', 'a', 'b'],
    ['ArrowRight', 'a', 'a.0'],
    ['ArrowLeft', 'a.1', 'a'],
    ['ArrowLeft', 'b', 'b']
  ])('%s from %s selects %s', (key, from, id) => {
    expect(treeKey(key, rows, from)).toEqual({ kind: 'select', id });
  });

  it.each([
    ['ArrowRight', 'a.1'],
    ['ArrowLeft', 'a'],
    ['Enter', 'a'],
    [' ', 'a.1']
  ])('%s opens or closes %s', (key, id) => {
    expect(treeKey(key, rows, id)).toEqual({ kind: 'toggle', id });
  });

  it('leaves other keys, and rows without children, alone', () => {
    expect(treeKey('Tab', rows, 'a')).toBeUndefined();
    expect(treeKey('Enter', rows, 'b')).toBeUndefined();
    expect(treeKey('ArrowDown', [], undefined)).toBeUndefined();
  });
});
