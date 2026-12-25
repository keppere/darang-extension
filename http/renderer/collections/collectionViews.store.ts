import { create } from 'zustand';
import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';
import { isRecord } from '@shared/utils/guards';

/** How this device shows a collection. It is no part of the document: each device, and each person, has its own. */
export interface CollectionView {
  /** The environment its requests are sent with. */
  readonly environmentId?: string;
  /** The item the tree is at. */
  readonly selectedId?: string;
  /** The request on the right, which stays while a folder is selected. */
  readonly requestId?: string;
  /** What the right side shows the settings of, in place of the request. Not kept for the next start. */
  readonly settingsOf?: { readonly folderId?: string };
  readonly collapsedIds: readonly string[];
}

const log = rootLog.child('http-collection-views');
const STORAGE_PREFIX = 'darang:http:collection:';
const EMPTY_VIEW: CollectionView = { collapsedIds: [] };

const readId = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

function loadView(collectionId: string): CollectionView {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(STORAGE_PREFIX + collectionId) ?? 'null'
    );
    if (!isRecord(stored)) return EMPTY_VIEW;
    return {
      environmentId: readId(stored.environmentId),
      selectedId: readId(stored.selectedId),
      requestId: readId(stored.requestId),
      collapsedIds: Array.isArray(stored.collapsedIds)
        ? stored.collapsedIds.flatMap(id => readId(id) ?? [])
        : []
    };
  } catch (err) {
    log.warn('A stored collection view could not be read', { reason: errorMessage(err) });
    return EMPTY_VIEW;
  }
}

function writeStorage(work: () => void): void {
  try {
    work();
  } catch (err) {
    // A full or blocked storage costs the view at the next start, and nothing now.
    log.warn('A collection view could not be stored', { reason: errorMessage(err) });
  }
}

const useCollectionViewsStore = create<{ views: Readonly<Record<string, CollectionView>> }>(() => ({
  views: {}
}));

/** Reads a view from storage once; until then the store has none. */
export function getCollectionView(collectionId: string): CollectionView {
  const known = useCollectionViewsStore.getState().views[collectionId];
  if (known) return known;
  const view = loadView(collectionId);
  useCollectionViewsStore.setState(({ views }) => ({ views: { ...views, [collectionId]: view } }));
  return view;
}

/** The view, once `getCollectionView` loaded it (`collectionSync.ts` does when it opens the collection). */
export const useCollectionView = (collectionId: string): CollectionView =>
  useCollectionViewsStore(s => s.views[collectionId] ?? EMPTY_VIEW);

function patchView(collectionId: string, patch: Partial<CollectionView>): void {
  const view = { ...getCollectionView(collectionId), ...patch };
  useCollectionViewsStore.setState(({ views }) => ({ views: { ...views, [collectionId]: view } }));
  writeStorage(() => localStorage.setItem(STORAGE_PREFIX + collectionId, JSON.stringify(view)));
}

export const chooseEnvironment = (collectionId: string, environmentId?: string): void =>
  patchView(collectionId, { environmentId });

export function selectItem(
  collectionId: string,
  selectedId: string,
  { isRequest }: { isRequest: boolean }
): void {
  patchView(
    collectionId,
    isRequest ? { selectedId, requestId: selectedId, settingsOf: undefined } : { selectedId }
  );
}

/** Shows the settings of a folder, or of the collection itself. */
export const showSettings = (collectionId: string, folderId?: string): void =>
  patchView(collectionId, { settingsOf: { folderId } });

export const hideSettings = (collectionId: string): void =>
  patchView(collectionId, { settingsOf: undefined });

export function setExpanded(
  collectionId: string,
  itemIds: readonly string[],
  isExpanded: boolean
): void {
  const { collapsedIds } = getCollectionView(collectionId);
  const others = collapsedIds.filter(id => !itemIds.includes(id));
  if (isExpanded && others.length === collapsedIds.length) return;
  patchView(collectionId, { collapsedIds: isExpanded ? others : [...others, ...itemIds] });
}

/** For a deleted collection. */
export function dropCollectionView(collectionId: string): void {
  useCollectionViewsStore.setState(({ views }) => ({
    views: Object.fromEntries(Object.entries(views).filter(([id]) => id !== collectionId))
  }));
  writeStorage(() => localStorage.removeItem(STORAGE_PREFIX + collectionId));
}
