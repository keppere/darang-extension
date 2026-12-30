import {
  createCloudDocumentRecord,
  getHostDocumentTab,
  getHostTabs,
  isCloudDocumentBeingDeleted,
  isHostSwitchingWorkspace,
  loadCloudDocuments,
  registerDocumentFlusher,
  setHostTabCloudDocumentId,
  updateCloudDocumentRecord,
  upsertCloudDocument
} from '@host/renderer/cloudDocuments';
import { notebookFileApi } from '@ext/notebook/renderer/notebookFileApi';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';
import { canonicalNotebookHash, serializeNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import { recordKnownPageTitle } from '@ext/notebook/renderer/notebookPageTitleCache';
import { notebookSaveBase } from '@ext/notebook/renderer/notebookSaveBase';
import { markSiblingTabsSaved } from '@ext/notebook/renderer/notebookSiblingSync';
import {
  isNotebookHostTab,
  notebookTabDocId,
  notebookTabFilePath
} from '@ext/notebook/renderer/notebookTabRef';

const log = rootLog.child('notebook-autosave');

/** Trailing debounce before autosaving a notebook edit (ms). */
export const NOTEBOOK_AUTOSAVE_DEBOUNCE_MS = 800;

/** Maximum wait before forcing an autosave during continuous typing (ms). */
export const NOTEBOOK_AUTOSAVE_MAX_WAIT_MS = 5000;

const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const maxWaitTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlightFlushes = new Map<string, Promise<void>>();
const inFlightDocFlushes = new Map<string, Promise<void>>();
const requeuedAfterFlight = new Set<string>();
const suppressedDepth = new Map<string, number>();

function clearTabTimers(tabId: string): void {
  const debounce = debounceTimers.get(tabId);
  if (debounce !== undefined) {
    clearTimeout(debounce);
    debounceTimers.delete(tabId);
  }
  const maxWait = maxWaitTimers.get(tabId);
  if (maxWait !== undefined) {
    clearTimeout(maxWait);
    maxWaitTimers.delete(tabId);
  }
}

function needsFlush(tabId: string): boolean {
  const tab = getHostDocumentTab(tabId);
  if (!isNotebookHostTab(tab)) return false;
  const nb = useNotebookStore.getState();
  if (nb.loadErrors[tabId]) return false;
  if (!nb.notebooks[tabId]) return false;
  return nb.isDirty(tabId);
}

async function writeNotebookSnapshot(tabId: string): Promise<void> {
  const tab = getHostDocumentTab(tabId);
  if (!isNotebookHostTab(tab)) return;

  const nbState = useNotebookStore.getState();
  if (nbState.loadErrors[tabId]) return;

  const snapshotDoc = nbState.notebooks[tabId];
  if (!snapshotDoc || !nbState.isDirty(tabId)) return;

  const snapshotHash = canonicalNotebookHash(snapshotDoc);
  const serialized = serializeNotebookV2(snapshotDoc);
  const title = snapshotDoc.title.trim() || tab.title || 'Untitled Notebook';
  const boundDocId = notebookTabDocId(tab);
  const filePath = notebookTabFilePath(tab);

  try {
    if (filePath) {
      await notebookFileApi.save(filePath, serialized);
    } else if (boundDocId) {
      const base = notebookSaveBase(tabId, boundDocId);
      const savedDoc = await updateCloudDocumentRecord({
        id: boundDocId,
        // A title nobody changed here may have been changed elsewhere since.
        name: base?.title === title ? undefined : title,
        content: serialized,
        baseContent: base?.content
      });
      const latestDoc = useNotebookStore.getState().notebooks[tabId];
      if (latestDoc) {
        if (canonicalNotebookHash(latestDoc) === snapshotHash) {
          useNotebookStore.getState().markSaved(tabId);
        } else {
          // A newer edit arrived while the write was in flight: advance savedHashes
          // before updating cloudStore so initializer never confuses it with a conflict.
          useNotebookStore.setState(s => ({
            savedHashes: { ...s.savedHashes, [tabId]: snapshotHash }
          }));
          useNotebookStore.getState().clearSaveError(tabId);
        }
      }
      markSiblingTabsSaved(tabId, boundDocId, snapshotHash);
      recordKnownPageTitle(savedDoc.id, savedDoc.name);
      upsertCloudDocument(savedDoc, { clearError: true });
      return;
    } else {
      const createdDoc = await createCloudDocumentRecord({
        name: title,
        type: 'notebook',
        content: serialized
      });
      recordKnownPageTitle(createdDoc.id, createdDoc.name);
      upsertCloudDocument(createdDoc, { clearError: true });
      setHostTabCloudDocumentId(tabId, createdDoc.id);
      const latestDoc = useNotebookStore.getState().notebooks[tabId];
      if (latestDoc) {
        if (canonicalNotebookHash(latestDoc) === snapshotHash) {
          useNotebookStore.getState().markSaved(tabId);
        } else {
          useNotebookStore.setState(s => ({
            savedHashes: { ...s.savedHashes, [tabId]: snapshotHash }
          }));
          useNotebookStore.getState().clearSaveError(tabId);
        }
      }
      return;
    }

    const latestDoc = useNotebookStore.getState().notebooks[tabId];
    if (!latestDoc) return;

    if (canonicalNotebookHash(latestDoc) === snapshotHash) {
      useNotebookStore.getState().markSaved(tabId);
      return;
    }

    useNotebookStore.setState(s => ({
      savedHashes: { ...s.savedHashes, [tabId]: snapshotHash }
    }));
    useNotebookStore.getState().clearSaveError(tabId);
  } catch (err) {
    const message = errorMessage(err);
    const latestTab = getHostDocumentTab(tabId);
    if (boundDocId && notebookTabDocId(latestTab) !== boundDocId) {
      return;
    }
    useNotebookStore.getState().setSaveError(tabId, message);
    if (
      boundDocId &&
      message.includes('Document not found') &&
      !isCloudDocumentBeingDeleted(boundDocId) &&
      !isHostSwitchingWorkspace()
    ) {
      void loadCloudDocuments().catch(refreshErr => {
        log.error('Failed to refresh cloud documents after missing document error', refreshErr, {
          tabId
        });
      });
    }
    throw err;
  }
}

function triggerDebouncedFlush(tabId: string): void {
  clearTabTimers(tabId);
  void flushNotebookAutosave(tabId).catch(err => {
    log.error('Notebook autosave failed', err, { tabId });
  });
}

/** Schedule a debounced autosave for the given notebook tab. */
export function scheduleNotebookAutosave(tabId: string): void {
  if (isNotebookAutosaveSuppressed(tabId)) return;

  const existingDebounce = debounceTimers.get(tabId);
  if (existingDebounce !== undefined) clearTimeout(existingDebounce);

  debounceTimers.set(
    tabId,
    setTimeout(() => triggerDebouncedFlush(tabId), NOTEBOOK_AUTOSAVE_DEBOUNCE_MS)
  );

  if (!maxWaitTimers.has(tabId)) {
    maxWaitTimers.set(
      tabId,
      setTimeout(() => triggerDebouncedFlush(tabId), NOTEBOOK_AUTOSAVE_MAX_WAIT_MS)
    );
  }

  if (inFlightFlushes.has(tabId)) {
    requeuedAfterFlight.add(tabId);
  }
}

/** Wait for any in-flight autosave flush on `tabId` to settle without throwing on save errors. */
export async function waitForPendingNotebookFlush(tabId: string): Promise<void> {
  while (inFlightFlushes.has(tabId)) {
    const existing = inFlightFlushes.get(tabId);
    if (!existing) break;
    await existing.catch(() => {
      // writeNotebookSnapshot already recorded saveErrors[tabId].
    });
  }
}

/**
 * Run `work` exclusively with respect to `flushNotebookAutosave(tabId)`: waits for any
 * in-flight flush to settle first, then registers `work` in `inFlightFlushes` so
 * concurrent flushes await `work` before writing.
 */
export async function runWithNotebookFlushBarrier(
  tabId: string,
  work: () => Promise<void>
): Promise<void> {
  await waitForPendingNotebookFlush(tabId);
  const barrier = work().finally(() => {
    if (inFlightFlushes.get(tabId) === barrier) {
      inFlightFlushes.delete(tabId);
    }
  });
  inFlightFlushes.set(tabId, barrier);
  await barrier;
}

async function executeHeldFlush(tabId: string): Promise<void> {
  clearTabTimers(tabId);
  requeuedAfterFlight.delete(tabId);
  while (needsFlush(tabId)) {
    await writeNotebookSnapshot(tabId);
  }
}

/**
 * Acquires the per-tab flush barriers for `tabIds` in sorted order, flushes any dirty
 * held tabs, and then runs `work` before releasing the barriers.
 */
export async function runWithNotebookFlushBarriers<T>(
  tabIds: readonly string[],
  work: () => Promise<T>
): Promise<T> {
  const orderedIds = [...new Set(tabIds)].sort();
  const acquireAt = async (index: number): Promise<T> => {
    if (index >= orderedIds.length) {
      await Promise.all(orderedIds.map(executeHeldFlush));
      return work();
    }
    let result!: T;
    await runWithNotebookFlushBarrier(orderedIds[index], async () => {
      result = await acquireAt(index + 1);
    });
    return result;
  };
  return acquireAt(0);
}

/** Flush any pending autosave for the given notebook tab immediately. */
export async function flushNotebookAutosave(tabId: string): Promise<void> {
  const existing = inFlightFlushes.get(tabId);
  if (existing) {
    await existing;
    if (!needsFlush(tabId)) return;
    return flushNotebookAutosave(tabId);
  }

  const boundDocId = notebookTabDocId(getHostDocumentTab(tabId));
  const existingDocFlush = boundDocId ? inFlightDocFlushes.get(boundDocId) : undefined;
  if (existingDocFlush) {
    await existingDocFlush.catch(() => {
      // Allow this tab to inspect needsFlush(tabId) and retry if still dirty.
    });
    if (!needsFlush(tabId)) return;
    return flushNotebookAutosave(tabId);
  }

  clearTabTimers(tabId);
  requeuedAfterFlight.delete(tabId);

  if (!needsFlush(tabId)) return;

  const work = writeNotebookSnapshot(tabId).finally(() => {
    if (inFlightFlushes.get(tabId) === work) {
      inFlightFlushes.delete(tabId);
    }
    if (boundDocId && inFlightDocFlushes.get(boundDocId) === work) {
      inFlightDocFlushes.delete(boundDocId);
    }
  });
  inFlightFlushes.set(tabId, work);
  if (boundDocId) {
    inFlightDocFlushes.set(boundDocId, work);
  }
  await work;

  if (requeuedAfterFlight.delete(tabId) || needsFlush(tabId)) {
    await flushNotebookAutosave(tabId);
  }
}

/** Flush all open dirty/pending notebook tabs immediately. */
export async function flushAllNotebookAutosaves(): Promise<void> {
  const tabs = getHostTabs();
  const candidateIds = new Set<string>();
  for (const tab of tabs) {
    if (!isNotebookHostTab(tab)) continue;
    if (hasPendingNotebookAutosave(tab.id) || useNotebookStore.getState().isDirty(tab.id)) {
      candidateIds.add(tab.id);
    }
  }
  for (const tabId of [
    ...debounceTimers.keys(),
    ...maxWaitTimers.keys(),
    ...inFlightFlushes.keys()
  ]) {
    candidateIds.add(tabId);
  }
  if (candidateIds.size === 0) return;

  const results = await Promise.allSettled([...candidateIds].map(id => flushNotebookAutosave(id)));
  const firstFailure = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  );
  if (firstFailure) {
    throw firstFailure.reason;
  }
}

/** Cancel any pending autosave timer for the given tab without writing. */
export function cancelNotebookAutosave(tabId: string): void {
  clearTabTimers(tabId);
  requeuedAfterFlight.delete(tabId);
}

/** Whether a tab currently has a pending or in-flight autosave. */
export function hasPendingNotebookAutosave(tabId: string): boolean {
  return (
    debounceTimers.has(tabId) ||
    maxWaitTimers.has(tabId) ||
    inFlightFlushes.has(tabId) ||
    requeuedAfterFlight.has(tabId)
  );
}

/** Whether autosave scheduling is currently suppressed for a tab (e.g. remote sync replace). */
export function isNotebookAutosaveSuppressed(tabId: string): boolean {
  return (suppressedDepth.get(tabId) ?? 0) > 0;
}

/** Run `work` while suppressing autosave scheduling for `tabId`. */
export function suppressNotebookAutosave(tabId: string, work: () => void): void {
  const depth = suppressedDepth.get(tabId) ?? 0;
  suppressedDepth.set(tabId, depth + 1);
  try {
    work();
  } finally {
    const nextDepth = (suppressedDepth.get(tabId) ?? 1) - 1;
    if (nextDepth <= 0) {
      suppressedDepth.delete(tabId);
    } else {
      suppressedDepth.set(tabId, nextDepth);
    }
  }
}

registerDocumentFlusher({
  id: 'notebook',
  label: { singular: 'notebook', plural: 'notebooks' },
  ownsTab: tab => isNotebookHostTab(tab),
  hasPendingTab: tabId =>
    Boolean(useNotebookStore.getState().notebooks[tabId]) &&
    (hasPendingNotebookAutosave(tabId) || useNotebookStore.getState().isDirty(tabId)),
  flushTab: tabId => flushNotebookAutosave(tabId),
  flushAll: () => flushAllNotebookAutosaves(),
  releaseTab: tabId => {
    cancelNotebookAutosave(tabId);
    useNotebookStore.getState().removeNotebook(tabId);
  }
});
