import { useMemo } from 'react';
import {
  resolveItemEnvironment,
  type EnvironmentSource,
  type ItemEnvironment
} from '@ext/http/shared/itemEnvironment';
import { useEnvironmentsStore } from '../environments.store';
import { getOpenCollection, useCollectionsStore } from './collections.store';
import { getCollectionView, useCollectionView } from './collectionViews.store';

/** The environment an item of an open collection uses now; that of the collection without an item. */
export function currentItemEnvironment(collectionId: string, itemId?: string): ItemEnvironment {
  const { environmentId } = getCollectionView(collectionId);
  const collection = getOpenCollection(collectionId)?.collection;
  return collection
    ? resolveItemEnvironment(collection, itemId, environmentId)
    : { environmentId, source: { kind: 'outer' }, outerId: environmentId };
}

export function useItemEnvironment(collectionId: string, itemId?: string): ItemEnvironment {
  const { environmentId } = useCollectionView(collectionId);
  const collection = useCollectionsStore(s => s.open[collectionId]?.collection);
  return useMemo(
    () =>
      collection
        ? resolveItemEnvironment(collection, itemId, environmentId)
        : { environmentId, source: { kind: 'outer' }, outerId: environmentId },
    [collection, itemId, environmentId]
  );
}

/** Whether an environment is known not to be on this device. Until the list is there, it may be. */
export const useIsMissing = (environmentId: string | undefined): boolean =>
  useEnvironmentsStore(
    s =>
      environmentId !== undefined &&
      s.hasLoaded &&
      !s.environments.some(({ id }) => id === environmentId)
  );

/** Who says which environment is used, in the user's words. */
export function sourceText(source: EnvironmentSource): string {
  switch (source.kind) {
    case 'request':
      return 'this request';
    case 'folder':
      return `the folder “${source.name}”`;
    case 'outer':
      return 'the collection';
    default:
      return source satisfies never;
  }
}
