import { create } from 'zustand';
import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';
import { isRecord } from '@shared/utils/guards';

/** How this device shows a collection. It is no part of the document: each device, and each person, has its own. */
export interface CollectionView {
  /** The environment its requests are sent with. */
  readonly environmentId?: string;
  /** The item the tree is at. Left out, it is at the collection itself. */
  readonly selectedId?: string;
  readonly collapsedIds: readonly string[];
  readonly sidebar?: SidebarView;
  readonly mock?: MockView;
}

/** What of the tree is shown in the sidebar. */
export interface SidebarView {
  /** Folders, or `WHOLE_COLLECTION`. */
  readonly shownIds: readonly string[];
  readonly foldedIds: readonly string[];
}

/** How its mock server is started here. */
export interface MockView {
  /** As typed. Empty for any free port. */
  readonly port: string;
  /** In milliseconds, as typed. */
  readonly delay: string;
  /** The example each request is answered with, where it is not the first. */
  readonly exampleIds: Readonly<Record<string, string>>;
  /** Not kept for the next start: it opens the server to every page. */
  readonly allowsWebPages: boolean;
}

const log = rootLog.child('http-collection-views');
const STORAGE_PREFIX = 'darang:http:collection:';
const EMPTY_VIEW: CollectionView = { collapsedIds: [] };
export const EMPTY_SIDEBAR_VIEW: SidebarView = { shownIds: [], foldedIds: [] };
export const EMPTY_MOCK_VIEW: MockView = {
  port: '',
  delay: '',
  exampleIds: {},
  allowsWebPages: false
};

const readId = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const readTexts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter(entry => typeof entry === 'string') : [];

const readText = (value: unknown): string => (typeof value === 'string' ? value : '');

function readMockView(value: unknown): MockView | undefined {
  if (!isRecord(value)) return undefined;
  const chosen = isRecord(value.exampleIds) ? Object.entries(value.exampleIds) : [];
  return {
    port: readText(value.port),
    delay: readText(value.delay),
    exampleIds: Object.fromEntries(
      chosen.flatMap(([requestId, id]) => (typeof id === 'string' ? [[requestId, id]] : []))
    ),
    allowsWebPages: false
  };
}

function loadView(collectionId: string): CollectionView {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(STORAGE_PREFIX + collectionId) ?? 'null'
    );
    if (!isRecord(stored)) return EMPTY_VIEW;
    return {
      environmentId: readId(stored.environmentId),
      selectedId: readId(stored.selectedId),
      collapsedIds: readTexts(stored.collapsedIds),
      sidebar: isRecord(stored.sidebar)
        ? {
            shownIds: readTexts(stored.sidebar.shownIds),
            foldedIds: readTexts(stored.sidebar.foldedIds)
          }
        : undefined,
      mock: readMockView(stored.mock)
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

/** Without an item, the collection itself. */
export const selectItem = (collectionId: string, selectedId: string | undefined): void =>
  patchView(collectionId, { selectedId });

/** Shows a folder in the sidebar, or the whole tree (`WHOLE_COLLECTION`), or stops to. */
export function showInSidebar(collectionId: string, id: string, isShown: boolean): void {
  const { sidebar = EMPTY_SIDEBAR_VIEW } = getCollectionView(collectionId);
  const others = sidebar.shownIds.filter(other => other !== id);
  patchView(collectionId, {
    sidebar: { ...sidebar, shownIds: isShown ? [...others, id] : others }
  });
}

export function foldInSidebar(collectionId: string, folderId: string, isFolded: boolean): void {
  const { sidebar = EMPTY_SIDEBAR_VIEW } = getCollectionView(collectionId);
  const others = sidebar.foldedIds.filter(id => id !== folderId);
  patchView(collectionId, {
    sidebar: { ...sidebar, foldedIds: isFolded ? [...others, folderId] : others }
  });
}

export function changeMockView(collectionId: string, patch: Partial<MockView>): void {
  const { mock = EMPTY_MOCK_VIEW } = getCollectionView(collectionId);
  patchView(collectionId, { mock: { ...mock, ...patch } });
}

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
