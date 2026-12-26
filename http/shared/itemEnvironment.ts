import type { HttpCollection, HttpField, HttpItem } from './collection.types';
import { ancestorIds, findItem, findRequest } from './collectionEdits';

/** Who says which environment an item uses. `outer` is the collection, or the notebook block or widget in its place. */
export type EnvironmentSource =
  { kind: 'request' } | { kind: 'folder'; id: string; name: string } | { kind: 'outer' };

/** The environment and the values an item of a collection is sent with. */
export interface ItemEnvironment {
  environmentId?: string;
  source: EnvironmentSource;
  /** The request's own values, which win over the variables of the environment and the collection. */
  values?: HttpField[];
  /** What it would use if nothing in the collection said otherwise. */
  outerId?: string;
}

const ownIdOf = (item: HttpItem | undefined): string | undefined =>
  item?.kind === 'request' || item?.kind === 'folder' ? item.environment?.environmentId : undefined;

/** The closest environment above an item, whatever the item says itself. */
export function environmentAbove(
  collection: HttpCollection,
  itemId: string,
  outerId: string | undefined
): Pick<ItemEnvironment, 'environmentId' | 'source'> {
  for (const id of ancestorIds(collection, itemId)) {
    const folder = findItem(collection, id);
    const environmentId = ownIdOf(folder);
    if (folder && environmentId !== undefined) {
      return { environmentId, source: { kind: 'folder', id, name: folder.name } };
    }
  }
  return { environmentId: outerId, source: { kind: 'outer' } };
}

/**
 * The environment of a request or folder: its own, else that of the closest folder around it, else `outerId`. One that
 * is not on this device is still the answer: the next one could be production.
 */
export function resolveItemEnvironment(
  collection: HttpCollection,
  itemId: string | undefined,
  outerId: string | undefined
): ItemEnvironment {
  if (itemId === undefined) {
    return { environmentId: outerId, source: { kind: 'outer' }, outerId };
  }
  const item = findItem(collection, itemId);
  const ownId = ownIdOf(item);
  const chosen: Pick<ItemEnvironment, 'environmentId' | 'source'> =
    item === undefined || ownId === undefined
      ? environmentAbove(collection, itemId, outerId)
      : {
          environmentId: ownId,
          source:
            item.kind === 'request'
              ? { kind: 'request' }
              : { kind: 'folder', id: item.id, name: item.name }
        };
  const values = findRequest(collection, itemId)?.environment?.values;
  return { ...chosen, ...(values?.length ? { values } : {}), outerId };
}

/** In place of the name of an environment that something names and this device does not have. */
export const NOT_ON_THIS_DEVICE = 'Not on this device';

/** What to say about an environment that is not on this device, at the place that names it. */
export function missingEnvironmentText(source: EnvironmentSource): string {
  switch (source.kind) {
    case 'request':
      return 'The environment that this request names itself is not on this device. Choose another one for it.';
    case 'folder':
      return `The environment of the folder “${source.name}” is not on this device. Choose another one for the folder, or one for this request.`;
    case 'outer':
      return 'The environment of this request is not on this device. Choose another one.';
    default:
      return source satisfies never;
  }
}

/** The same where the request is shown in its collection, and `outer` is that. */
export const missingInCollectionText = (source: EnvironmentSource): string =>
  source.kind === 'outer'
    ? 'The environment chosen for the collection is not on this device. Choose another one in its Requests tab, or one for this request.'
    : missingEnvironmentText(source);

/** The names that requests of a collection have values of their own for. */
export const valueNames = (collection: HttpCollection): string[] =>
  collection.items.flatMap(item =>
    item.kind === 'request' ? (item.environment?.values ?? []).map(({ name }) => name.trim()) : []
  );
