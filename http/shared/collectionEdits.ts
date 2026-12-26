import type {
  HttpDocs,
  HttpCollection,
  HttpField,
  HttpFolder,
  HttpItem,
  HttpRequestItem,
  HttpRequestTemplate
} from './collection.types';
import type { ScriptPhase } from './scripts/script.types';

/**
 * Edits of a collection. Each returns a new one, or the same object when there is nothing to change, and touches only the
 * items it is about: what this version cannot read is copied along, and another device's edits still merge.
 */

/**
 * What a new request starts with. The lists and the scripts are there from the start: a list that two devices each begin
 * is one device's list after a merge.
 */
export const emptyLists = (): Pick<
  HttpRequestItem,
  'checks' | 'captures' | 'scripts' | 'examples' | 'environment'
> => ({
  checks: [],
  captures: [],
  scripts: {},
  examples: [],
  environment: { values: [] }
});

const withItems = (collection: HttpCollection, items: HttpItem[]): HttpCollection => ({
  ...collection,
  items
});

export const findItem = (collection: HttpCollection, id: string): HttpItem | undefined =>
  collection.items.find(item => item.id === id);

export function findRequest(collection: HttpCollection, id: string): HttpRequestItem | undefined {
  const item = findItem(collection, id);
  return item?.kind === 'request' ? item : undefined;
}

/** The items by parent, in order. The top level is under `undefined`. */
export function itemsByParent(items: readonly HttpItem[]): Map<string | undefined, HttpItem[]> {
  const byParent = new Map<string | undefined, HttpItem[]>();
  for (const item of items) {
    const siblings = byParent.get(item.parentId);
    if (siblings) siblings.push(item);
    else byParent.set(item.parentId, [item]);
  }
  return byParent;
}

/** The id itself and everything below it. */
export function subtreeIds(items: readonly HttpItem[], id: string): Set<string> {
  const byParent = itemsByParent(items);
  const ids = new Set<string>();
  const pending = [id];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (ids.has(next)) continue;
    ids.add(next);
    for (const child of byParent.get(next) ?? []) pending.push(child.id);
  }
  return ids;
}

/** The folders an item is in, from the inside out. */
export function ancestorIds(collection: HttpCollection, id: string): string[] {
  const ids: string[] = [];
  let parentId = findItem(collection, id)?.parentId;
  // Two devices that move folders into each other can make a ring of them.
  while (parentId !== undefined && !ids.includes(parentId)) {
    ids.push(parentId);
    parentId = findItem(collection, parentId)?.parentId;
  }
  return ids;
}

export interface NewItem {
  id: string;
  name: string;
  parentId?: string;
}

const isFolder = (collection: HttpCollection, id: string): boolean =>
  findItem(collection, id)?.kind === 'folder';

/** The folder a new item was asked for, or the top level when it is gone. */
const parentFor = (collection: HttpCollection, { parentId }: NewItem): string | undefined =>
  parentId !== undefined && isFolder(collection, parentId) ? parentId : undefined;

export function addFolder(collection: HttpCollection, folder: NewItem): HttpCollection {
  const item: HttpFolder = {
    kind: 'folder',
    id: folder.id,
    parentId: parentFor(collection, folder),
    name: folder.name
  };
  return withItems(collection, [...collection.items, item]);
}

export function addRequest(collection: HttpCollection, request: NewItem): HttpCollection {
  const item: HttpRequestItem = {
    kind: 'request',
    id: request.id,
    parentId: parentFor(collection, request),
    name: request.name,
    request: { method: 'GET', url: '', params: [], headers: [] },
    ...emptyLists()
  };
  return withItems(collection, [...collection.items, item]);
}

/** The checks, captured values, scripts or examples of a request. */
export function editRequestItem(
  collection: HttpCollection,
  id: string,
  edit: (item: HttpRequestItem) => HttpRequestItem
): HttpCollection {
  const item = findRequest(collection, id);
  const next = item && edit(item);
  if (!next || next === item) return collection;
  return withItems(
    collection,
    collection.items.map(candidate => (candidate === item ? next : candidate))
  );
}

/** The environment a folder or a request names itself. Without an id, that of what is around it is used. */
export function chooseItemEnvironment(
  collection: HttpCollection,
  id: string,
  environmentId: string | undefined
): HttpCollection {
  const change = <T extends HttpFolder | HttpRequestItem>(item: T): T => ({
    ...item,
    environment: { ...item.environment, environmentId }
  });
  return withItems(
    collection,
    collection.items.map(item =>
      item.id === id && item.kind !== 'unsupported' ? change(item) : item
    )
  );
}

export const editValues = (
  collection: HttpCollection,
  id: string,
  values: HttpField[]
): HttpCollection =>
  editRequestItem(collection, id, item => ({
    ...item,
    environment: { ...item.environment, values }
  }));

/** Changes the text of a script. An emptied one stays, so that two devices still edit the same text. */
export const editScript = (
  collection: HttpCollection,
  id: string,
  phase: ScriptPhase,
  text: string
): HttpCollection =>
  editRequestItem(collection, id, item => ({
    ...item,
    scripts: { ...item.scripts, [phase]: { ...item.scripts?.[phase], text } }
  }));

/** The variables that requests of a collection capture values for. A secret of the same name would refuse them. */
export const capturedNames = ({ items }: HttpCollection): string[] =>
  items.flatMap(item =>
    item.kind === 'request'
      ? (item.captures ?? []).flatMap(capture =>
          capture.kind === 'unsupported' ? [] : [capture.variable.trim()]
        )
      : []
  );

/** An item of an unknown kind keeps its name: where that kind holds it is not known. */
export const isRenamable = (item: HttpItem): boolean => item.kind !== 'unsupported';

export function renameItem(collection: HttpCollection, id: string, name: string): HttpCollection {
  const next = name.trim();
  const item = findItem(collection, id);
  if (!item || !isRenamable(item) || next === '' || next === item.name) return collection;
  return withItems(
    collection,
    collection.items.map(candidate =>
      candidate.id === id ? { ...candidate, name: next } : candidate
    )
  );
}

/** `edit` gets the request's template and returns the next one, copied with a spread. */
export function editRequest(
  collection: HttpCollection,
  id: string,
  edit: (request: HttpRequestTemplate) => HttpRequestTemplate
): HttpCollection {
  const item = findRequest(collection, id);
  if (!item) return collection;
  const request = edit(item.request);
  if (request === item.request) return collection;
  return withItems(
    collection,
    collection.items.map(candidate => (candidate === item ? { ...item, request } : candidate))
  );
}

/** The notes of a request or a folder. */
export function editDocs(
  collection: HttpCollection,
  id: string,
  docs: HttpDocs | undefined
): HttpCollection {
  const item = findItem(collection, id);
  if (!item || item.kind === 'unsupported' || item.docs === docs) return collection;
  return withItems(
    collection,
    collection.items.map(candidate => (candidate === item ? { ...item, docs } : candidate))
  );
}

/** Where an item goes: into a folder or the top level, before one of the items there or after them all. */
export interface MoveTarget {
  parentId?: string;
  beforeId?: string;
}

/** False too where the item is already. */
export function canMoveTo(collection: HttpCollection, id: string, target: MoveTarget): boolean {
  const item = findItem(collection, id);
  if (!item) return false;
  if (target.beforeId !== undefined) {
    const before = findItem(collection, target.beforeId);
    if (!before || before.parentId !== target.parentId) return false;
  }
  if (target.parentId === item.parentId) {
    const siblings = itemsByParent(collection.items).get(item.parentId) ?? [];
    const following = siblings[siblings.indexOf(item) + 1];
    return target.beforeId !== id && target.beforeId !== following?.id;
  }
  if (target.parentId === undefined) return true;
  return (
    isFolder(collection, target.parentId) && !subtreeIds(collection.items, id).has(target.parentId)
  );
}

export function moveItem(
  collection: HttpCollection,
  id: string,
  target: MoveTarget
): HttpCollection {
  const item = findItem(collection, id);
  if (!item || !canMoveTo(collection, id, target)) return collection;
  const rest = collection.items.filter(candidate => candidate !== item);
  const at =
    target.beforeId === undefined
      ? rest.length
      : rest.findIndex(candidate => candidate.id === target.beforeId);
  const moved = item.parentId === target.parentId ? item : { ...item, parentId: target.parentId };
  return withItems(collection, [...rest.slice(0, at), moved, ...rest.slice(at)]);
}

export type Shift = 'up' | 'down' | 'in' | 'out';

/** Moves an item one step: among its siblings, into the folder above it, or out behind its own folder. */
export function shiftItem(collection: HttpCollection, id: string, shift: Shift): HttpCollection {
  const item = findItem(collection, id);
  if (!item) return collection;
  const byParent = itemsByParent(collection.items);
  const { parentId } = item;
  const siblings = byParent.get(parentId) ?? [];
  const index = siblings.indexOf(item);
  switch (shift) {
    case 'up':
      if (index === 0) return collection;
      return moveItem(collection, id, { parentId, beforeId: siblings[index - 1].id });
    case 'down':
      if (index === siblings.length - 1) return collection;
      return moveItem(collection, id, { parentId, beforeId: siblings[index + 2]?.id });
    case 'in': {
      const above = siblings[index - 1];
      return above?.kind === 'folder'
        ? moveItem(collection, id, { parentId: above.id })
        : collection;
    }
    case 'out': {
      const parent = parentId === undefined ? undefined : findItem(collection, parentId);
      if (!parent) return collection;
      const uncles = byParent.get(parent.parentId) ?? [];
      return moveItem(collection, id, {
        parentId: parent.parentId,
        beforeId: uncles[uncles.indexOf(parent) + 1]?.id
      });
    }
    default:
      return shift satisfies never;
  }
}

/** Copies an item with everything below it, right after the original. `newId` gives each copy its id. */
export function duplicateItem(
  collection: HttpCollection,
  id: string,
  newId: () => string
): { collection: HttpCollection; copyId?: string; copyIds: ReadonlyMap<string, string> } {
  const item = findItem(collection, id);
  if (!item) return { collection, copyIds: new Map() };
  const originals = subtreeIds(collection.items, id);
  const copyIds = new Map([...originals].map(original => [original, newId()]));
  const copies = collection.items.flatMap((original): HttpItem[] => {
    const copyId = copyIds.get(original.id);
    if (copyId === undefined) return [];
    const copy = { ...structuredClone(original), id: copyId };
    if (original === item) {
      return [isRenamable(item) ? { ...copy, name: `${item.name} copy` } : copy];
    }
    return [{ ...copy, parentId: copyIds.get(original.parentId ?? '') }];
  });
  const at = collection.items.indexOf(item) + 1;
  return {
    collection: withItems(collection, [
      ...collection.items.slice(0, at),
      ...copies,
      ...collection.items.slice(at)
    ]),
    copyId: copyIds.get(id),
    copyIds
  };
}

/** Deletes an item and everything below it. */
export function deleteItem(collection: HttpCollection, id: string): HttpCollection {
  if (!findItem(collection, id)) return collection;
  const gone = subtreeIds(collection.items, id);
  return withItems(
    collection,
    collection.items.filter(item => !gone.has(item.id))
  );
}

/** A name no sibling has: `New request`, `New request 2`… */
export function freeName(
  collection: HttpCollection,
  parentId: string | undefined,
  base: string
): string {
  const taken = new Set(
    collection.items.filter(item => item.parentId === parentId).map(item => item.name)
  );
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
  return name;
}
