import {
  createCloudDocumentRecord,
  isCloudDocumentDeletedHere,
  isHostSyncOrAuthBusy,
  registerDocumentFlusher,
  updateCloudDocumentRecord,
  upsertCloudDocument
} from '@host/renderer/cloudDocuments';
import { log as rootLog } from '@host/renderer/log';
import type { CloudDocument } from '@shared/types/document.types';
import { errorMessage } from '@shared/utils/errors';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import {
  COLLECTION_TYPE,
  parseCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import {
  getOpenCollection,
  hasUnsavedEdits,
  isSameVersion,
  isScratch,
  patchCollection,
  useCollectionsStore,
  type OpenCollection
} from './collections.store';
import { openTabCollectionId, tabCollectionId } from './collectionTabs';
import { storeScratch } from '../request/scratch';

const log = rootLog.child('http-collections');

/** Quiet time after an edit before it is saved (ms). */
export const AUTOSAVE_DEBOUNCE_MS = 800;
/** Longest an edit waits while more edits keep arriving (ms). */
export const AUTOSAVE_MAX_WAIT_MS = 5_000;
/** How many replaced versions are remembered, each with its text: a late list is seconds old, not hours. */
const REPLACED_VERSIONS = 8;

const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const maxWaitTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** The last write queued per collection. The next one starts when it settles, so one is in flight at a time. */
const writeQueues = new Map<string, Promise<void>>();

function clearTimers(collectionId: string): void {
  clearTimeout(debounceTimers.get(collectionId));
  clearTimeout(maxWaitTimers.get(collectionId));
  debounceTimers.delete(collectionId);
  maxWaitTimers.delete(collectionId);
}

/** One write of a collection at a time, whether a tab shows it or not. */
export function enqueueWrite(collectionId: string, work: () => Promise<void>): Promise<void> {
  const previous = writeQueues.get(collectionId);
  // A failed write was reported by its own caller; the next one still runs.
  const run = previous ? previous.then(work, work) : work();
  writeQueues.set(collectionId, run);
  const release = () => {
    if (writeQueues.get(collectionId) === run) writeQueues.delete(collectionId);
  };
  void run.then(release, release);
  return run;
}

async function store(
  collectionId: string,
  { name, baseText }: OpenCollection,
  content: string
): Promise<CloudDocument> {
  try {
    return await updateCloudDocumentRecord({ id: collectionId, content, baseContent: baseText });
  } catch (err) {
    const wasDeletedElsewhere =
      errorMessage(err).includes('Document not found') &&
      !isCloudDocumentDeletedHere(collectionId) &&
      !isHostSyncOrAuthBusy();
    if (!wasDeletedElsewhere) throw err;
    // It was edited here while another device deleted it: the edit wins, under the same id.
    return createCloudDocumentRecord({ name, type: COLLECTION_TYPE, content, id: collectionId });
  }
}

/** Takes over what a save left stored: the saved text, or that merged with another device's edits. */
function settle(
  collectionId: string,
  saved: HttpCollection,
  text: string,
  stored: CloudDocument
): void {
  const entry = getOpenCollection(collectionId);
  if (!entry) return;
  const version = {
    name: stored.name,
    stored: { updatedAt: stored.updatedAt, content: stored.content },
    // What is stored now was not replaced, also when its text was stored before at the same time.
    replaced: [...entry.replaced, entry.stored]
      .filter(replaced => !isSameVersion(replaced, stored))
      .slice(-REPLACED_VERSIONS),
    saveError: undefined
  };
  if (entry.collection === saved && stored.content !== null && stored.content !== text) {
    const merged = parseCollection(stored.content);
    if (merged.ok) {
      patchCollection(collectionId, {
        ...version,
        collection: merged.collection,
        saved: merged.collection,
        baseText: stored.content
      });
      return;
    }
  }
  // With newer edits here, the base stays what they were made on: their save is then merged with what was stored now.
  patchCollection(collectionId, { ...version, saved, baseText: text });
}

/** Writes the collection as it is now, if it has unsaved edits. Rejects, and shows why, when that fails. */
async function writeSnapshot(collectionId: string): Promise<void> {
  const entry = getOpenCollection(collectionId);
  if (!entry || !hasUnsavedEdits(entry)) return;
  const text = serializeCollection(entry.collection);
  try {
    if (text === entry.baseText) {
      patchCollection(collectionId, { saved: entry.collection, saveError: undefined });
      return;
    }
    if (isScratch(collectionId)) {
      storeScratch(collectionId, text);
      patchCollection(collectionId, {
        saved: entry.collection,
        baseText: text,
        saveError: undefined
      });
      return;
    }
    const stored = await store(collectionId, entry, text);
    // Listed first: once nothing is unsaved here, the collection follows the list again. The host lists none deleted here.
    upsertCloudDocument(stored, { clearError: true });
    settle(collectionId, entry.collection, text, stored);
  } catch (err) {
    patchCollection(collectionId, { saveError: errorMessage(err) });
    throw err;
  }
}

function saveInBackground(collectionId: string): void {
  clearTimers(collectionId);
  enqueueWrite(collectionId, () => writeSnapshot(collectionId)).catch(err => {
    log.error('Saving a collection failed', err, { collectionId });
  });
}

export function scheduleSave(collectionId: string): void {
  clearTimeout(debounceTimers.get(collectionId));
  debounceTimers.set(
    collectionId,
    setTimeout(() => saveInBackground(collectionId), AUTOSAVE_DEBOUNCE_MS)
  );
  if (!maxWaitTimers.has(collectionId)) {
    maxWaitTimers.set(
      collectionId,
      setTimeout(() => saveInBackground(collectionId), AUTOSAVE_MAX_WAIT_MS)
    );
  }
}

/** Saves now, edits made while a write was in flight included. Rejects when the collection could not be saved. */
export function flushCollection(collectionId: string): Promise<void> {
  return enqueueWrite(collectionId, async () => {
    for (;;) {
      clearTimers(collectionId);
      await writeSnapshot(collectionId);
      const entry = getOpenCollection(collectionId);
      if (!entry || !hasUnsavedEdits(entry)) return;
    }
  });
}

function hasPendingSave(collectionId: string): boolean {
  const entry = getOpenCollection(collectionId);
  return entry !== undefined && (writeQueues.has(collectionId) || hasUnsavedEdits(entry));
}

async function flushAll(): Promise<void> {
  const pending = Object.keys(useCollectionsStore.getState().open).filter(hasPendingSave);
  const results = await Promise.allSettled(pending.map(flushCollection));
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
}

/** Saves the collection a tab shows. */
export async function flushTab(tabId: string): Promise<void> {
  const collectionId = openTabCollectionId(tabId);
  if (collectionId !== undefined) await flushCollection(collectionId);
}

export function hasTabSaveError(tabId: string): boolean {
  const collectionId = openTabCollectionId(tabId);
  return collectionId !== undefined && getOpenCollection(collectionId)?.saveError !== undefined;
}

/**
 * Saves every collection shortly after it is edited, and answers the host's flushes (closing a tab or the app, a sync).
 * Returns the stop function; a save already scheduled still runs after it.
 */
export function startCollectionAutosave(): () => void {
  for (const [collectionId, entry] of Object.entries(useCollectionsStore.getState().open)) {
    if (hasUnsavedEdits(entry)) scheduleSave(collectionId);
  }
  const unsubscribe = useCollectionsStore.subscribe(({ open }, previous) => {
    if (open === previous.open) return;
    for (const collectionId of Object.keys(previous.open)) {
      if (!open[collectionId]) clearTimers(collectionId);
    }
    for (const [collectionId, entry] of Object.entries(open)) {
      const isEdited = previous.open[collectionId]?.collection !== entry.collection;
      if (isEdited && hasUnsavedEdits(entry)) scheduleSave(collectionId);
    }
  });
  const unregister = registerDocumentFlusher({
    id: COLLECTION_TYPE,
    label: { singular: 'collection', plural: 'collections' },
    ownsTab: tab => tabCollectionId(tab) !== undefined,
    hasPendingTab: tabId => {
      const collectionId = openTabCollectionId(tabId);
      return collectionId !== undefined && hasPendingSave(collectionId);
    },
    flushTab,
    flushAll
  });
  return () => {
    unsubscribe();
    unregister();
  };
}
