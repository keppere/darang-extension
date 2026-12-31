import {
  createCloudDocumentRecord,
  getHostDocumentTab,
  isHostExtensionTabOpen,
  isHostSwitchingWorkspace,
  listHostExtensionTabs,
  registerDocumentFlusher,
  setHostTabCloudDocumentId,
  updateCloudDocumentRecord,
  upsertCloudDocument
} from '@host/renderer/cloudDocuments';
import { savedSizeProblem } from '@ext/whiteboard/renderer/core/boardLimits';
import { utf8ByteLength } from '@shared/utils/utf8Size';
import { errorMessage } from '@shared/utils/errors';
import { serializeScene } from '@ext/whiteboard/shared/parse';
import { useWhiteboardStore } from '@ext/whiteboard/renderer/whiteboard.store';
import {
  getManagedWhiteboard,
  releaseWhiteboardSession,
  registerWhiteboardSessionMutationHandler,
  updateManagedWhiteboardCloudDocId
} from '@ext/whiteboard/renderer/tab/whiteboardSessionRegistry';
import {
  commitActiveWhiteboardTextEdit,
  isWhiteboardTextEditing
} from '@ext/whiteboard/renderer/tab/whiteboardEditorBridge';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('whiteboard-autosave');

export const WHITEBOARD_AUTOSAVE_DEBOUNCE_MS = 800;
export const WHITEBOARD_AUTOSAVE_MAX_WAIT_MS = 5_000;

const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const maxWaitTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlightFlushes = new Map<string, Promise<void>>();
const requeuedAfterFlight = new Set<string>();
/** The content of a save main has not answered yet: a save sent after it was made from this one, not from the last saved. */
const contentInFlight = new Map<string, string>();

let suppressDepth = 0;

function clearTimers(tabId: string): void {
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

function getOpenWhiteboardTab(tabId: string) {
  const tab = getHostDocumentTab(tabId);
  return tab?.extension?.kind === 'whiteboard' ? tab : undefined;
}

function isDirtyOrErrored(tabId: string): boolean {
  const tab = getOpenWhiteboardTab(tabId);
  if (!tab) return false;
  const storeEntry = useWhiteboardStore.getState().entries[tabId];
  if (storeEntry?.loadError) return false;
  const entry = getManagedWhiteboard(tabId);
  if (!entry || entry.session.isReadOnly()) return false;
  return entry.session.isDirty() || Boolean(storeEntry?.saveError);
}

function needsWhiteboardFlush(tabId: string): boolean {
  if (isDirtyOrErrored(tabId)) return true;
  const tab = getOpenWhiteboardTab(tabId);
  if (!tab) return false;
  if (useWhiteboardStore.getState().entries[tabId]?.loadError) return false;
  const entry = getManagedWhiteboard(tabId);
  if (!entry || entry.session.isReadOnly()) return false;
  return isWhiteboardTextEditing(tabId);
}

async function performSave(tabId: string): Promise<void> {
  const tab = getOpenWhiteboardTab(tabId);
  const entry = getManagedWhiteboard(tabId);
  if (!tab || !entry) return;
  if (useWhiteboardStore.getState().entries[tabId]?.loadError) return;
  if (entry.session.isReadOnly()) return;

  const scene = entry.session.getScene();
  const serialized = serializeScene(scene);
  const byteLength = utf8ByteLength(serialized);
  const dirtyRevSnapshot = entry.session.getDirtyRevision();
  const title = tab.title.trim() || 'Untitled Whiteboard';

  useWhiteboardStore.getState().setSaving(tabId, true);

  try {
    const problem = savedSizeProblem(serialized.length);
    if (problem) throw new Error(problem);
    const baseContent =
      contentInFlight.get(tabId) ?? useWhiteboardStore.getState().entries[tabId]?.savedContent;
    contentInFlight.set(tabId, serialized);
    const savedDoc = tab.cloudDocumentId
      ? await updateCloudDocumentRecord({
          id: tab.cloudDocumentId,
          content: serialized,
          baseContent,
          connectionId: tab.connectionId || undefined,
          database: tab.database || undefined
        })
      : await createCloudDocumentRecord({
          name: title,
          type: 'whiteboard',
          content: serialized,
          connectionId: tab.connectionId || undefined,
          database: tab.database || undefined
        });

    const liveEntry = getManagedWhiteboard(tabId);
    if (!isHostExtensionTabOpen(tabId, 'whiteboard') || !liveEntry) {
      upsertCloudDocument(savedDoc);
      return;
    }

    if (
      !tab.cloudDocumentId ||
      (tab.extension?.kind === 'whiteboard' && tab.extension.payload.docId !== savedDoc.id)
    ) {
      setHostTabCloudDocumentId(tabId, savedDoc.id);
      updateManagedWhiteboardCloudDocId(tabId, savedDoc.id);
    }

    liveEntry.session.markSaved(dirtyRevSnapshot);
    useWhiteboardStore.getState().markSaved(tabId, {
      cloudDocumentId: savedDoc.id,
      savedContent: serialized,
      updatedAt: savedDoc.updatedAt,
      byteLength
    });

    if (liveEntry.session.isDirty()) {
      useWhiteboardStore.getState().setDirtyState(tabId, {
        dirty: true,
        dirtyRevision: liveEntry.session.getDirtyRevision(),
        byteLength: utf8ByteLength(serializeScene(liveEntry.session.getScene()))
      });
    }

    upsertCloudDocument(savedDoc, { clearError: true });
  } catch (err) {
    const message = errorMessage(err);
    const liveEntry = getManagedWhiteboard(tabId);
    useWhiteboardStore.getState().setSaveError(tabId, message);
    if (liveEntry) {
      useWhiteboardStore.getState().setDirtyState(tabId, {
        dirty: true,
        dirtyRevision: liveEntry.session.getDirtyRevision(),
        byteLength
      });
    }
    throw err;
  } finally {
    if (contentInFlight.get(tabId) === serialized) contentInFlight.delete(tabId);
  }
}

async function executeHeldFlush(tabId: string): Promise<void> {
  if (!needsWhiteboardFlush(tabId)) return;
  if (isWhiteboardTextEditing(tabId)) {
    await commitActiveWhiteboardTextEdit(tabId);
  }
  while (isDirtyOrErrored(tabId) || requeuedAfterFlight.delete(tabId)) {
    clearTimers(tabId);
    requeuedAfterFlight.delete(tabId);
    if (!isDirtyOrErrored(tabId)) break;
    await performSave(tabId);
  }
}

/** Flushes any pending dirty edits or active text draft for `tabId` on the shared per-tab queue. */
export async function saveWhiteboardNow(tabId: string): Promise<void> {
  return flushWhiteboardAutosave(tabId);
}

function triggerBackgroundFlush(tabId: string): void {
  clearTimers(tabId);
  void flushTab(tabId, { keepsTextField: true }).catch(err => {
    log.error('Whiteboard autosave failed', err, { tabId });
  });
}

export function scheduleWhiteboardAutosave(tabId: string): void {
  if (suppressDepth > 0) return;
  const tab = getOpenWhiteboardTab(tabId);
  const entry = getManagedWhiteboard(tabId);
  if (!tab || !entry || entry.session.isReadOnly()) return;
  if (useWhiteboardStore.getState().entries[tabId]?.loadError) return;

  const existingDebounce = debounceTimers.get(tabId);
  if (existingDebounce !== undefined) clearTimeout(existingDebounce);

  debounceTimers.set(
    tabId,
    setTimeout(() => triggerBackgroundFlush(tabId), WHITEBOARD_AUTOSAVE_DEBOUNCE_MS)
  );

  if (!maxWaitTimers.has(tabId)) {
    maxWaitTimers.set(
      tabId,
      setTimeout(() => triggerBackgroundFlush(tabId), WHITEBOARD_AUTOSAVE_MAX_WAIT_MS)
    );
  }

  if (inFlightFlushes.has(tabId)) {
    requeuedAfterFlight.add(tabId);
  }
}

export function cancelWhiteboardAutosave(tabId: string): void {
  clearTimers(tabId);
  requeuedAfterFlight.delete(tabId);
}

export function hasPendingWhiteboardAutosave(tabId: string): boolean {
  return (
    debounceTimers.has(tabId) ||
    maxWaitTimers.has(tabId) ||
    inFlightFlushes.has(tabId) ||
    requeuedAfterFlight.has(tabId)
  );
}

export function hasUnsavedWhiteboardChanges(tabId: string): boolean {
  const storeEntry = useWhiteboardStore.getState().entries[tabId];
  if (storeEntry?.loadError) return false;
  if (hasPendingWhiteboardAutosave(tabId)) return true;
  if (isWhiteboardTextEditing(tabId)) return true;
  const entry = getManagedWhiteboard(tabId);
  if (entry?.session.isDirty()) return true;
  return Boolean(storeEntry?.saveError);
}

/** Waits for any active save or barrier on `tabId` to settle without throwing on errors. */
export async function waitForPendingWhiteboardFlush(tabId: string): Promise<void> {
  while (inFlightFlushes.has(tabId)) {
    const existing = inFlightFlushes.get(tabId);
    if (!existing) break;
    await existing.catch(() => {
      // performSave already records saveError; barrier errors propagate to the barrier caller.
    });
  }
}

/**
 * Runs `work` exclusively on the shared per-tab queue for `tabId`: waits for any active save or
 * prior barrier to settle, then registers the barrier so concurrent flushes/saves await `work`.
 */
export async function runWithWhiteboardFlushBarrier<T>(
  tabId: string,
  work: () => Promise<T>
): Promise<T> {
  // Not `waitForPendingWhiteboardFlush`: returning from it takes a microtask, long enough for another
  // waiter to see the same free slot. The last check and the claim below must stay synchronous.
  for (let held = inFlightFlushes.get(tabId); held; held = inFlightFlushes.get(tabId)) {
    await held.catch(() => {
      // performSave already records saveError; barrier errors propagate to the barrier caller.
    });
  }
  const run = work();
  const queueEntry = run.then(
    () => undefined,
    () => undefined
  );
  const tracked = queueEntry.finally(() => {
    if (inFlightFlushes.get(tabId) === tracked) {
      inFlightFlushes.delete(tabId);
    }
  });
  inFlightFlushes.set(tabId, tracked);
  try {
    return await run;
  } finally {
    await tracked;
  }
}

/**
 * Acquires the per-tab queue barriers for all `tabIds` in deterministic sorted order and exposes
 * `flushHeldTab(tabId)` so callers can flush held tabs without self-deadlocking.
 */
export async function runWithWhiteboardFlushBarriers<T>(
  tabIds: readonly string[],
  work: (flushHeldTab: (tabId: string) => Promise<void>) => Promise<T>
): Promise<T> {
  const orderedIds = [...new Set(tabIds)].sort();
  const heldIds = new Set(orderedIds);

  const flushHeldTab = async (tabId: string): Promise<void> => {
    if (!heldIds.has(tabId)) {
      return flushWhiteboardAutosave(tabId);
    }
    await executeHeldFlush(tabId);
  };

  const acquireAt = async (index: number): Promise<T> => {
    if (index >= orderedIds.length) {
      return work(flushHeldTab);
    }
    return runWithWhiteboardFlushBarrier(orderedIds[index], () => acquireAt(index + 1));
  };

  return acquireAt(0);
}

/** Commits any open in-canvas text editor and immediately flushes the whiteboard save. */
export async function saveWhiteboardForUserAction(tabId: string): Promise<void> {
  if (useWhiteboardStore.getState().entries[tabId]?.loadError) return;
  if (inFlightFlushes.has(tabId)) {
    await waitForPendingWhiteboardFlush(tabId);
    if (!needsWhiteboardFlush(tabId)) return;
    return flushWhiteboardAutosave(tabId);
  }
  if (isWhiteboardTextEditing(tabId)) {
    await commitActiveWhiteboardTextEdit(tabId);
  }
  if (inFlightFlushes.has(tabId)) {
    await waitForPendingWhiteboardFlush(tabId);
    if (!needsWhiteboardFlush(tabId)) return;
    return flushWhiteboardAutosave(tabId);
  }
  clearTimers(tabId);
  requeuedAfterFlight.delete(tabId);

  const work = performSave(tabId).finally(() => {
    if (inFlightFlushes.get(tabId) === work) {
      inFlightFlushes.delete(tabId);
    }
  });
  inFlightFlushes.set(tabId, work);
  await work;

  if (requeuedAfterFlight.delete(tabId) || isDirtyOrErrored(tabId)) {
    await flushWhiteboardAutosave(tabId);
  }
}

export async function flushWhiteboardAutosave(tabId: string): Promise<void> {
  return flushTab(tabId, { keepsTextField: false });
}

/**
 * `keepsTextField` is for a save that nobody asked for: a text field that is open stays open, and its text is saved once it is
 * finished. Closed in the middle of a word, the rest of the letters would go to the board, where each one is the key of a tool.
 */
async function flushTab(tabId: string, options: { keepsTextField: boolean }): Promise<void> {
  const needsFlush = options.keepsTextField ? isDirtyOrErrored : needsWhiteboardFlush;
  const existing = inFlightFlushes.get(tabId);
  if (existing) {
    await existing;
    if (!needsFlush(tabId)) return;
    return flushTab(tabId, options);
  }

  clearTimers(tabId);
  requeuedAfterFlight.delete(tabId);
  if (!needsFlush(tabId)) return;

  if (!options.keepsTextField && isWhiteboardTextEditing(tabId)) {
    await commitActiveWhiteboardTextEdit(tabId);
  }
  if (inFlightFlushes.has(tabId)) {
    return flushTab(tabId, options);
  }
  clearTimers(tabId);
  requeuedAfterFlight.delete(tabId);
  if (!needsFlush(tabId)) return;

  const work = performSave(tabId).finally(() => {
    if (inFlightFlushes.get(tabId) === work) {
      inFlightFlushes.delete(tabId);
    }
  });
  inFlightFlushes.set(tabId, work);
  await work;

  if (requeuedAfterFlight.delete(tabId) || isDirtyOrErrored(tabId)) {
    await flushTab(tabId, options);
  }
}

export async function flushAllWhiteboardAutosaves(): Promise<void> {
  const wbTabs = listHostExtensionTabs('whiteboard');
  const ids = new Set<string>(wbTabs.filter(t => hasUnsavedWhiteboardChanges(t.id)).map(t => t.id));
  for (const tabId of [
    ...debounceTimers.keys(),
    ...maxWaitTimers.keys(),
    ...inFlightFlushes.keys()
  ]) {
    ids.add(tabId);
  }
  if (ids.size === 0) return;
  const results = await Promise.allSettled([...ids].map(id => flushWhiteboardAutosave(id)));
  const firstFailure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (firstFailure) {
    throw firstFailure.reason;
  }
}

export function suppressWhiteboardAutosaveCallbacks<T>(fn: () => T): T {
  suppressDepth += 1;
  try {
    return fn();
  } finally {
    suppressDepth -= 1;
  }
}

/**
 * A reload does not wait, unlike closing the window, for which the host asks `flushAll` first. So everything unsaved is sent
 * to main before this returns, past the queue; main writes it although the page is gone.
 */
function saveBeforeUnload(): void {
  if (isHostSwitchingWorkspace()) return;
  for (const { id: tabId, cloudDocumentId } of listHostExtensionTabs('whiteboard')) {
    // Its document is just being made: a second save would make another one.
    if (!cloudDocumentId && contentInFlight.has(tabId)) continue;
    if (isWhiteboardTextEditing(tabId)) void commitActiveWhiteboardTextEdit(tabId);
    if (!isDirtyOrErrored(tabId)) continue;
    void performSave(tabId).catch(err => {
      log.error('Saving a whiteboard before the page unloads failed', err, { tabId });
    });
  }
}

window.addEventListener('beforeunload', saveBeforeUnload);

registerWhiteboardSessionMutationHandler(tabId => {
  scheduleWhiteboardAutosave(tabId);
});

registerDocumentFlusher({
  id: 'whiteboard',
  label: { singular: 'whiteboard', plural: 'whiteboards' },
  ownsTab: tab => tab.extension?.kind === 'whiteboard',
  hasPendingTab: hasUnsavedWhiteboardChanges,
  flushTab: flushWhiteboardAutosave,
  flushAll: flushAllWhiteboardAutosaves,
  releaseTab: tabId => {
    cancelWhiteboardAutosave(tabId);
    releaseWhiteboardSession(tabId);
  }
});
