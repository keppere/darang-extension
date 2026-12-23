import {
  createCloudDocumentRecord,
  getHostDocumentTab,
  getHostTabs,
  isCloudDocumentBeingDeleted,
  isHostSyncOrAuthBusy,
  registerDocumentFlusher,
  renameHostTab,
  setHostTabCloudDocumentId,
  setHostTabFilePath,
  updateCloudDocumentRecord,
  upsertCloudDocument,
  type HostDocumentTab
} from '@host/renderer/cloudDocuments';
import { writeLocalFile } from '@host/renderer/files';
import { log as rootLog } from '@host/renderer/log';
import { promptHostDialog } from '@host/renderer/uiState';
import type { CloudDocument } from '@shared/types/document.types';
import type { DashboardDocument } from '@shared/types/query.types';
import { errorMessage } from '@shared/utils/errors';
import {
  hasSamePersistedContent,
  serializeDashboard
} from '@ext/dashboard/shared/dashboardSerialization';
import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';
import { dashboardTabDocId, dashboardTabFilePath } from '@ext/dashboard/renderer/dashboardTabRef';

const log = rootLog.child('dashboard-autosave');

/** Quiet time after an edit before it is saved (ms). */
export const DASHBOARD_AUTOSAVE_DEBOUNCE_MS = 800;
/** Longest an edit waits while more edits keep arriving (ms). */
export const DASHBOARD_AUTOSAVE_MAX_WAIT_MS = 5_000;

const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const maxWaitTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** The last write queued per tab. The next one starts when it settles, so a tab has one write in flight. */
const writeQueues = new Map<string, Promise<void>>();

function clearTimers(tabId: string): void {
  clearTimeout(debounceTimers.get(tabId));
  clearTimeout(maxWaitTimers.get(tabId));
  debounceTimers.delete(tabId);
  maxWaitTimers.delete(tabId);
}

function getDashboardTab(tabId: string): HostDocumentTab | undefined {
  const tab = getHostDocumentTab(tabId);
  return tab?.extension?.kind === 'dashboard' ? tab : undefined;
}

function enqueueWrite(tabId: string, work: () => Promise<void>): Promise<void> {
  const previous = writeQueues.get(tabId);
  // A failed write was reported by its own caller; the next one still runs.
  const run = previous ? previous.then(work, work) : work();
  writeQueues.set(tabId, run);
  const release = () => {
    if (writeQueues.get(tabId) === run) writeQueues.delete(tabId);
  };
  void run.then(release, release);
  return run;
}

function createRecord(
  tab: HostDocumentTab,
  doc: DashboardDocument,
  name: string,
  id?: string
): Promise<CloudDocument> {
  const { defaultConnectionId, defaultDatabase } = doc.metadata;
  return createCloudDocumentRecord({
    name,
    type: 'dashboard',
    content: serializeDashboard(doc),
    connectionId: defaultConnectionId || tab.connectionId || undefined,
    database: (defaultConnectionId ? defaultDatabase : tab.database) || undefined,
    id
  });
}

async function updateRecord(
  tab: HostDocumentTab,
  docId: string,
  doc: DashboardDocument
): Promise<CloudDocument> {
  try {
    return await updateCloudDocumentRecord({
      id: docId,
      content: serializeDashboard(doc),
      baseContent: useDashboardStore.getState().savedTexts[tab.id]
    });
  } catch (err) {
    const wasRemovedElsewhere =
      errorMessage(err).includes('Document not found') &&
      !isCloudDocumentBeingDeleted(docId) &&
      !isHostSyncOrAuthBusy() &&
      getDashboardTab(tab.id) !== undefined;
    if (!wasRemovedElsewhere) throw err;
    // Another device deleted it while it was edited here: the edit wins, under the same id.
    return createRecord(tab, doc, tab.title, docId);
  }
}

/** Write the tab's dashboard as it is now, if it has unsaved edits. Rejects, and shows why, when that fails. */
async function writeSnapshot(tabId: string): Promise<void> {
  const store = useDashboardStore.getState();
  const tab = getDashboardTab(tabId);
  const doc = store.dashboards[tabId];
  if (!tab || !doc) return;
  if (!store.isDirty(tabId)) {
    store.clearSaveError(tabId);
    return;
  }

  const filePath = dashboardTabFilePath(tab);
  const docId = dashboardTabDocId(tab);
  try {
    if (filePath) {
      await writeLocalFile(filePath, serializeDashboard(doc, { pretty: true }));
    } else if (docId) {
      upsertCloudDocument(await updateRecord(tab, docId, doc), { clearError: true });
    } else {
      const created = await createRecord(tab, doc, tab.title);
      upsertCloudDocument(created, { clearError: true });
      setHostTabCloudDocumentId(tabId, created.id);
    }
    store.markSaved(tabId, doc);
  } catch (err) {
    store.setSaveError(tabId, errorMessage(err));
    throw err;
  }
}

function saveInBackground(tabId: string): void {
  clearTimers(tabId);
  enqueueWrite(tabId, () => writeSnapshot(tabId)).catch(err => {
    log.error('Dashboard autosave failed', err, { tabId });
  });
}

function scheduleDashboardAutosave(tabId: string): void {
  clearTimeout(debounceTimers.get(tabId));
  debounceTimers.set(
    tabId,
    setTimeout(() => saveInBackground(tabId), DASHBOARD_AUTOSAVE_DEBOUNCE_MS)
  );
  if (!maxWaitTimers.has(tabId)) {
    maxWaitTimers.set(
      tabId,
      setTimeout(() => saveInBackground(tabId), DASHBOARD_AUTOSAVE_MAX_WAIT_MS)
    );
  }
}

/** Save now, including edits made while a write was in flight. Rejects when the dashboard could not be saved. */
export function flushDashboardAutosave(tabId: string): Promise<void> {
  return enqueueWrite(tabId, async () => {
    do {
      clearTimers(tabId);
      await writeSnapshot(tabId);
    } while (getDashboardTab(tabId) && useDashboardStore.getState().isDirty(tabId));
  });
}

/** Resolves once no write of this tab is in flight, whether or not the writes worked. */
export async function waitForDashboardWrites(tabId: string): Promise<void> {
  await writeQueues.get(tabId)?.catch(() => undefined);
}

function hasUnsavedDashboard(tabId: string): boolean {
  const { dashboards, isDirty } = useDashboardStore.getState();
  return Boolean(dashboards[tabId]) && (writeQueues.has(tabId) || isDirty(tabId));
}

async function flushAllDashboards(): Promise<void> {
  const pending = getHostTabs().filter(
    tab => tab.extension?.kind === 'dashboard' && hasUnsavedDashboard(tab.id)
  );
  const results = await Promise.allSettled(pending.map(tab => flushDashboardAutosave(tab.id)));
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
}

/**
 * Save a copy under a name the user gives and go on in the copy. A dashboard that was never saved just gets its
 * document that way.
 */
export async function saveDashboardAs(tabId: string): Promise<void> {
  const title = getDashboardTab(tabId)?.title;
  if (title === undefined || !useDashboardStore.getState().dashboards[tabId]) return;
  const name = await promptHostDialog({
    title: 'Save Dashboard As',
    message: 'Enter a name for this dashboard:',
    promptDefaultValue: title,
    confirmText: 'Save',
    cancelText: 'Cancel'
  });
  if (!name) return;

  await enqueueWrite(tabId, async () => {
    const tab = getDashboardTab(tabId);
    if (!tab) return;
    clearTimers(tabId);
    if (dashboardTabFilePath(tab) || dashboardTabDocId(tab)) {
      await writeSnapshot(tabId).catch(err => {
        // Saving a copy is the way out when the original cannot be written.
        log.warn('Saving a copy of a dashboard that could not be saved itself', {
          tabId,
          reason: errorMessage(err)
        });
      });
    }
    const doc = useDashboardStore.getState().dashboards[tabId];
    if (!doc) return;
    const created = await createRecord(tab, doc, name);
    upsertCloudDocument(created, { clearError: true });
    setHostTabFilePath(tabId, undefined);
    setHostTabCloudDocumentId(tabId, created.id);
    renameHostTab(tabId, created.name);
    useDashboardStore.getState().markSaved(tabId, doc);
  });
}

/**
 * Save every dashboard shortly after it is edited, and answer the host's flushes (closing a tab or the app, a sync
 * reload). Returns the stop function; a save already scheduled still runs after it, so no edit is lost.
 */
export function startDashboardAutosave(): () => void {
  const { dashboards, isDirty } = useDashboardStore.getState();
  for (const tabId of Object.keys(dashboards)) {
    if (isDirty(tabId)) scheduleDashboardAutosave(tabId);
  }

  const unsubscribe = useDashboardStore.subscribe((state, prev) => {
    if (state.dashboards === prev.dashboards) return;
    for (const [tabId, doc] of Object.entries(state.dashboards)) {
      const before = prev.dashboards[tabId];
      // Opening a dashboard, and running its widgets, change the store but not what is saved.
      if (!before || before === doc || hasSamePersistedContent(before, doc)) continue;
      // Also when the edit leads back to the saved content: a write in flight may be about to save something else.
      scheduleDashboardAutosave(tabId);
    }
  });

  const unregister = registerDocumentFlusher({
    id: 'dashboard',
    label: { singular: 'dashboard', plural: 'dashboards' },
    ownsTab: tab => tab.extension?.kind === 'dashboard',
    hasPendingTab: hasUnsavedDashboard,
    flushTab: flushDashboardAutosave,
    flushAll: flushAllDashboards,
    releaseTab: tabId => {
      clearTimers(tabId);
      useDashboardStore.getState().removeDashboard(tabId);
    }
  });

  return () => {
    unsubscribe();
    unregister();
  };
}
