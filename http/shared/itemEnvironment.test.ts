import { describe, expect, it } from 'vitest';
import type { HttpCollection } from './collection.types';
import { emptyCollection } from './collectionDocument';
import { addFolder, addRequest, chooseItemEnvironment, editValues } from './collectionEdits';
import { environmentAbove, resolveItemEnvironment, valueNames } from './itemEnvironment';

function nested(): HttpCollection {
  let collection = emptyCollection();
  collection = addFolder(collection, { id: 'outer', name: 'Outer' });
  collection = addFolder(collection, { id: 'inner', name: 'Inner', parentId: 'outer' });
  collection = addRequest(collection, { id: 'deep', name: 'Deep', parentId: 'inner' });
  return addRequest(collection, { id: 'top', name: 'Top' });
}

describe('resolveItemEnvironment', () => {
  it('takes the closest one: the request, its folders from the inside out, then the collection', () => {
    let collection = nested();
    const now = () => resolveItemEnvironment(collection, 'deep', 'e0');
    expect(now()).toEqual({ environmentId: 'e0', source: { kind: 'outer' }, outerId: 'e0' });
    collection = chooseItemEnvironment(collection, 'outer', 'e1');
    expect(now()).toMatchObject({ environmentId: 'e1', source: { kind: 'folder', id: 'outer' } });
    collection = chooseItemEnvironment(collection, 'inner', 'e2');
    expect(now()).toMatchObject({ environmentId: 'e2', source: { name: 'Inner' } });
    collection = chooseItemEnvironment(collection, 'deep', 'e3');
    expect(now()).toEqual({ environmentId: 'e3', source: { kind: 'request' }, outerId: 'e0' });
    expect(environmentAbove(collection, 'deep', 'e0')).toMatchObject({ environmentId: 'e2' });
    collection = chooseItemEnvironment(collection, 'deep', undefined);
    expect(now()).toMatchObject({ environmentId: 'e2' });
    expect(resolveItemEnvironment(collection, 'top', 'e0')).toMatchObject({ environmentId: 'e0' });
  });

  it('answers for a folder with its own, and for the collection with the outer one', () => {
    const collection = chooseItemEnvironment(nested(), 'inner', 'e2');
    expect(resolveItemEnvironment(collection, 'inner', 'e0').environmentId).toBe('e2');
    expect(resolveItemEnvironment(collection, undefined, 'e0').environmentId).toBe('e0');
  });

  it('ends in a ring of folders', () => {
    const collection = nested();
    const items = collection.items.map(item =>
      item.id === 'outer' ? { ...item, parentId: 'inner' } : item
    );
    expect(
      resolveItemEnvironment({ ...collection, items }, 'deep', undefined).environmentId
    ).toBeUndefined();
  });

  it('brings the values of the request', () => {
    const values = [{ id: 'v', name: ' limit ', value: '5' }];
    const collection = editValues(nested(), 'deep', values);
    expect(resolveItemEnvironment(collection, 'deep', 'e0').values).toEqual(values);
    expect(resolveItemEnvironment(collection, 'top', 'e0').values).toBeUndefined();
    expect(valueNames(collection)).toEqual(['limit']);
  });
});
