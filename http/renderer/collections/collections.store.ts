import { create } from 'zustand';
import type { CloudDocument } from '@shared/types/document.types';
import type { HttpCollection } from '@ext/http/shared/collection.types';

/**
 * A request that is in no collection yet is the only item of one that is no document (`request/scratch.ts`). It opens,
 * is edited and is sent like any other, and is kept in this device's own storage.
 */
const SCRATCH_PREFIX = 'scratch:';
export const newScratchId = (): string => SCRATCH_PREFIX + crypto.randomUUID();
export const isScratch = (collectionId: string): boolean => collectionId.startsWith(SCRATCH_PREFIX);

/** One version of the stored document. Two writes can share a timestamp, so it takes the text to tell them apart. */
export type StoredVersion = Pick<CloudDocument, 'updatedAt' | 'content'>;

/** A collection some tab shows. All of its tabs read and edit this one copy. */
export interface OpenCollection {
  readonly name: string;
  readonly collection: HttpCollection;
  /** `collection` as last loaded or saved: the same object while nothing is unsaved. */
  readonly saved: HttpCollection;
  /** The stored text `saved` stands for. A save says it was made on this one, so that another device's edits are merged. */
  readonly baseText: string;
  /** The stored document as last seen. Its text differs from `baseText` while a merge waits for newer edits to be saved. */
  readonly stored: StoredVersion;
  /** The versions that saves made here replaced. A list asked for before a save can still bring one. */
  readonly replaced: readonly StoredVersion[];
  readonly saveError?: string;
}

interface CollectionsStore {
  open: Readonly<Record<string, OpenCollection>>;
  /** Why a collection a tab asks for cannot be shown. */
  problems: Readonly<Record<string, string>>;
}

/** The open collections by document id. Tabs edit with `editCollection`; `collectionSync.ts` loads, `collectionAutosave.ts` saves. */
export const useCollectionsStore = create<CollectionsStore>(() => ({ open: {}, problems: {} }));

export const getOpenCollection = (collectionId: string): OpenCollection | undefined =>
  useCollectionsStore.getState().open[collectionId];

export const isSameVersion = (a: StoredVersion, b: StoredVersion): boolean =>
  a.updatedAt === b.updatedAt && a.content === b.content;

export const hasUnsavedEdits = ({ collection, saved }: OpenCollection): boolean =>
  collection !== saved;

const without = <T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([other]) => other !== key));

export function showCollection(collectionId: string, entry: OpenCollection): void {
  useCollectionsStore.setState(({ open, problems }) => ({
    open: { ...open, [collectionId]: entry },
    problems: collectionId in problems ? without(problems, collectionId) : problems
  }));
}

export function patchCollection(collectionId: string, patch: Partial<OpenCollection>): void {
  useCollectionsStore.setState(({ open }) =>
    open[collectionId]
      ? { open: { ...open, [collectionId]: { ...open[collectionId], ...patch } } }
      : {}
  );
}

/** Applies a pure edit (`shared/collectionEdits.ts`). Autosave takes it from there. */
export function editCollection(
  collectionId: string,
  edit: (collection: HttpCollection) => HttpCollection
): void {
  const entry = getOpenCollection(collectionId);
  if (!entry) return;
  const collection = edit(entry.collection);
  if (collection !== entry.collection) patchCollection(collectionId, { collection });
}

/** Lets go of a collection, unsaved edits included. With a `problem`, its tabs say why. */
export function forgetCollection(collectionId: string, problem?: string): void {
  const { open, problems } = useCollectionsStore.getState();
  if (!(collectionId in open) && problems[collectionId] === problem) return;
  useCollectionsStore.setState({
    open: collectionId in open ? without(open, collectionId) : open,
    problems:
      problem === undefined
        ? without(problems, collectionId)
        : { ...problems, [collectionId]: problem }
  });
}
