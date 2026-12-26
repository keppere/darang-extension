import { describe, expect, it } from 'vitest';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { addFolder, addRequest } from '@ext/http/shared/collectionEdits';
import { collectionTreeRows } from '@ext/http/shared/collectionTree';
import { treeCommand } from './treeKeys';

const collection = [
  (c = emptyCollection()) => addFolder(c, { id: 'f', name: 'F' }),
  (c = emptyCollection()) => addRequest(c, { id: 'r', name: 'R', parentId: 'f' }),
  (c = emptyCollection()) => addRequest(c, { id: 'z', name: 'Z' })
].reduce((c, edit) => edit(c), emptyCollection());

function press(
  key: string,
  selectedId?: string,
  options: { alt?: boolean; closed?: boolean } = {}
) {
  const rows = collectionTreeRows(collection, new Set(options.closed ? ['f'] : []));
  const command = treeCommand(rows, selectedId, {
    key,
    altKey: options.alt ?? false,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false
  });
  return command && [command.kind, command.row?.item.id];
}

describe('the keys of the tree', () => {
  it('walks the rows and stays at the ends', () => {
    expect(press('ArrowDown')).toEqual(['select', 'f']);
    expect(press('ArrowDown', 'r')).toEqual(['select', 'z']);
    expect(press('ArrowDown', 'z')).toEqual(['select', 'z']);
    expect(press('End', 'f')).toEqual(['select', 'z']);
  });

  it('has the collection above the first row', () => {
    expect(press('ArrowUp', 'f')).toEqual(['select', undefined]);
    expect(press('Home', 'z')).toEqual(['select', undefined]);
    expect(press('ArrowLeft', 'z')).toEqual(['select', undefined]);
    expect(press('ArrowRight')).toEqual(['select', 'f']);
  });

  it('opens and closes folders, and steps in and out of them', () => {
    expect(press('ArrowRight', 'f', { closed: true })).toEqual(['expand', 'f']);
    expect(press('ArrowRight', 'f')).toEqual(['select', 'r']);
    expect(press('ArrowLeft', 'r')).toEqual(['select', 'f']);
    expect(press('ArrowLeft', 'f')).toEqual(['collapse', 'f']);
  });

  it('acts on the selected row only', () => {
    expect(press('F2', 'r')).toEqual(['rename', 'r']);
    expect(press('Delete', 'r')).toEqual(['delete', 'r']);
    expect(press('Delete')).toBeUndefined();
    expect(press('ArrowUp', 'z', { alt: true })).toEqual(['shift', 'z']);
    expect(press('a', 'r')).toBeUndefined();
  });
});
