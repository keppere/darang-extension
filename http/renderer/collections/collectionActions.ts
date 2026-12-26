import { hostDialogs } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import type { HttpCollection, HttpItem } from '@ext/http/shared/collection.types';
import {
  addFolder,
  addRequest,
  deleteItem,
  duplicateItem,
  findItem,
  freeName,
  moveItem,
  renameItem,
  shiftItem,
  subtreeIds,
  type MoveTarget,
  type Shift
} from '@ext/http/shared/collectionEdits';
import { editCollection, getOpenCollection } from './collections.store';
import { closeRequestTabs, openRequestTab } from './collectionTabs';
import { copyHeldCredentials, dropHeldCredentials } from '../request/heldCredentials.store';
import { dropSends } from '../request/sends.store';
import { changeCollection, readCollection } from './storedCollections';
import { getCollectionView, selectItem, setExpanded } from './collectionViews.store';

const itemOf = (collectionId: string, itemId: string): HttpItem | undefined => {
  const entry = getOpenCollection(collectionId);
  return entry && findItem(entry.collection, itemId);
};

const NEW_NAMES = { folder: 'New folder', request: 'New request' } as const;

/** Adds an item under a name that is free there, in the folder `near` names or beside the item it names, and selects it. */
function addItem(
  collectionId: string,
  kind: keyof typeof NEW_NAMES,
  nearId: string | undefined
): string {
  const near = nearId === undefined ? undefined : itemOf(collectionId, nearId);
  const parentId = near?.kind === 'folder' ? near.id : near?.parentId;
  const id = crypto.randomUUID();
  const add = kind === 'folder' ? addFolder : addRequest;
  editCollection(collectionId, collection =>
    add(collection, { id, parentId, name: freeName(collection, parentId, NEW_NAMES[kind]) })
  );
  if (parentId !== undefined) setExpanded(collectionId, [parentId], true);
  selectItem(collectionId, id);
  return id;
}

/** Without an item to be near, it goes beside what is selected. An empty id is near nothing: the top level. */
export function addFolderHere(
  collectionId: string,
  nearId = getCollectionView(collectionId).selectedId
): void {
  addItem(collectionId, 'folder', nearId);
}

/** As `addFolderHere`, and opens it: there is nothing to see of a new request but its editor. */
export function addRequestHere(
  collectionId: string,
  nearId = getCollectionView(collectionId).selectedId
): void {
  openRequestTab(collectionId, addItem(collectionId, 'request', nearId));
}

/** Also for a collection that no tab shows. One that is open says itself when it could not be saved. */
async function store(
  collectionId: string,
  edit: (collection: HttpCollection) => HttpCollection
): Promise<void> {
  if (getOpenCollection(collectionId)) {
    editCollection(collectionId, edit);
    return;
  }
  try {
    await changeCollection(collectionId, edit);
  } catch (err) {
    await hostDialogs.alert({
      title: 'Could not change the collection',
      message: errorMessage(err)
    });
  }
}

export async function askToRename(collectionId: string, item: HttpItem): Promise<void> {
  const name = await hostDialogs.prompt({
    title: item.kind === 'folder' ? 'Rename Folder' : 'Rename Request',
    message: 'Enter new name:',
    promptDefaultValue: item.name,
    confirmText: 'Rename',
    cancelText: 'Cancel'
  });
  if (name) await store(collectionId, collection => renameItem(collection, item.id, name));
}

export function duplicate(collectionId: string, item: HttpItem): void {
  let copyId: string | undefined;
  let copyIds: ReadonlyMap<string, string> = new Map();
  editCollection(collectionId, collection => {
    const result = duplicateItem(collection, item.id, () => crypto.randomUUID());
    copyId = result.copyId;
    copyIds = result.copyIds;
    return result.collection;
  });
  copyHeldCredentials(collectionId, copyIds);
  if (copyId !== undefined) selectItem(collectionId, copyId);
}

export async function askToDelete(collectionId: string, item: HttpItem): Promise<void> {
  const collection = readCollection(collectionId);
  if (!collection) return;
  const below = subtreeIds(collection.items, item.id).size - 1;
  const others = below === 1 ? 'the item' : `the ${below} items`;
  const isConfirmed = await hostDialogs.confirm({
    title: `Delete ${item.name}?`,
    message:
      below > 0
        ? `"${item.name}" and ${others} in it will be deleted. This cannot be undone.`
        : `"${item.name}" will be deleted. This cannot be undone.`,
    confirmText: 'Delete',
    isDangerous: true
  });
  if (!isConfirmed) return;
  // Read again: a merge can have come in while the question was open.
  const now = readCollection(collectionId);
  if (!now) return;
  const gone = subtreeIds(now.items, item.id);
  await store(collectionId, current => deleteItem(current, item.id));
  closeRequestTabs(collectionId, gone);
  dropSends(collectionId, gone);
  dropHeldCredentials(collectionId, gone);
}

export function move(collectionId: string, itemId: string, target: MoveTarget): void {
  editCollection(collectionId, collection => moveItem(collection, itemId, target));
  if (target.parentId !== undefined) setExpanded(collectionId, [target.parentId], true);
}

export function shift(collectionId: string, itemId: string, direction: Shift): void {
  editCollection(collectionId, collection => shiftItem(collection, itemId, direction));
  // Into a closed folder, it would be out of sight.
  const parentId = itemOf(collectionId, itemId)?.parentId;
  if (parentId !== undefined) setExpanded(collectionId, [parentId], true);
}
