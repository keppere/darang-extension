import { useEffect, useRef } from 'react';
import {
  createCloudDocumentRecord,
  getHostCloudDocuments,
  getHostDocumentTab,
  isCloudDocumentBeingDeleted,
  isHostSyncOrAuthBusy,
  pushDocumentConflictNotice,
  renameHostTab,
  setHostTabCloudDocumentId,
  updateCloudDocumentRecord,
  upsertCloudDocument,
  useAuthLoading,
  useCloudDocuments,
  useCloudSyncStatus,
  useHostTabs
} from '@host/renderer/cloudDocuments';
import { readLocalFile } from '@host/renderer/files';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import {
  cancelNotebookAutosave,
  hasPendingNotebookAutosave,
  runWithNotebookFlushBarrier,
  scheduleNotebookAutosave,
  suppressNotebookAutosave,
  waitForPendingNotebookFlush
} from '@ext/notebook/renderer/notebookAutosave';
import { notebookSaveBase } from '@ext/notebook/renderer/notebookSaveBase';
import { log as rootLog } from '@host/renderer/log';
import { canonicalNotebookHash, serializeNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import type { validateNotebookJson as ValidateNotebookJsonType } from '@ext/notebook/renderer/notebookSerialization';
import {
  isNotebookHostTab,
  notebookTabDocId,
  notebookTabFilePath
} from '@ext/notebook/renderer/notebookTabRef';
import type { CloudDocument } from '@shared/types/document.types';
import { errorMessage } from '@shared/utils/errors';

const log = rootLog.child('notebook-init');

type ValidateNotebookJsonFn = typeof ValidateNotebookJsonType;

let validatorPromise: Promise<ValidateNotebookJsonFn> | null = null;

function getValidateNotebookJson(): Promise<ValidateNotebookJsonFn> {
  if (!validatorPromise) {
    validatorPromise = import('@ext/notebook/renderer/notebookSerialization').then(
      mod => mod.validateNotebookJson
    );
  }
  return validatorPromise;
}

interface SeenCloudRevision {
  docId: string;
  updatedAt?: string;
  content: string | null | undefined;
  name: string;
}

interface ReconcileCloudTabParams {
  tabId: string;
  tabTitle: string;
  cloudDoc: CloudDocument;
  seenRevisions: Map<string, SeenCloudRevision>;
  inFlight: Set<string>;
  isUnmounted: () => boolean;
}

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

function formatConflictName(title: string, now: Date): string {
  const stamp = `${now.getUTCFullYear()}${padTwo(now.getUTCMonth() + 1)}${padTwo(
    now.getUTCDate()
  )}-${padTwo(now.getUTCHours())}${padTwo(now.getUTCMinutes())}`;
  return `${title} (conflict ${stamp})`;
}

function canApplyInitialLoad(tabId: string): boolean {
  return Boolean(getHostDocumentTab(tabId)) && !useNotebookStore.getState().notebooks[tabId];
}

function loadInitialFileText(
  tabId: string,
  tabTitle: string,
  raw: string,
  validateNotebookJson: ValidateNotebookJsonFn
): void {
  const validation = validateNotebookJson(raw, 'file', { fallbackTitle: tabTitle });
  if (!canApplyInitialLoad(tabId)) return;
  if (validation.ok) {
    useNotebookStore.getState().loadNotebook(tabId, validation.doc);
    renameHostTab(tabId, validation.doc.title);
  } else {
    useNotebookStore.getState().setLoadError(tabId, validation.error);
  }
}

async function reconcileLoadedCloudTab({
  tabId,
  tabTitle,
  cloudDoc,
  seenRevisions,
  inFlight,
  isUnmounted
}: ReconcileCloudTabParams): Promise<void> {
  if (cloudDoc.content === null || cloudDoc.content === undefined) return;

  const snapshot: SeenCloudRevision = {
    docId: cloudDoc.id,
    updatedAt: cloudDoc.updatedAt,
    content: cloudDoc.content,
    name: cloudDoc.name
  };

  const seen = seenRevisions.get(tabId);
  if (
    seen &&
    seen.docId === snapshot.docId &&
    seen.updatedAt === snapshot.updatedAt &&
    seen.content === snapshot.content &&
    seen.name === snapshot.name
  ) {
    return;
  }

  const validateNotebookJson = await getValidateNotebookJson();
  const validation = validateNotebookJson(cloudDoc.content || '{"cells":[]}', 'cloud', {
    documentName: cloudDoc.name
  });

  // Saved again while this waited: the run for that version compares it, and this one would take it for a foreign edit.
  const stored = getHostCloudDocuments().find(d => d.id === cloudDoc.id);
  if (stored && (stored.updatedAt !== cloudDoc.updatedAt || stored.content !== cloudDoc.content)) {
    return;
  }

  const nbStore = useNotebookStore.getState();
  const currentDoc = nbStore.notebooks[tabId];
  if (!currentDoc) return;

  const savedHash = nbStore.savedHashes[tabId] ?? '';

  if (!seen || seen.docId !== snapshot.docId) {
    // Tab was pre-loaded synchronously (for example by openCloudDocumentTab) or switched in-tab.
    // Only treat as a remote change if cloud content already diverged from what was loaded.
    seenRevisions.set(tabId, snapshot);
    if (validation.ok && canonicalNotebookHash(validation.doc) === savedHash && savedHash !== '') {
      return;
    }
  }

  if (!validation.ok) {
    seenRevisions.set(tabId, snapshot);
    const isClean = !nbStore.isDirty(tabId) && !hasPendingNotebookAutosave(tabId);
    if (isClean) {
      cancelNotebookAutosave(tabId);
      suppressNotebookAutosave(tabId, () => {
        useNotebookStore.getState().setLoadError(tabId, validation.error);
      });
    }
    return;
  }

  const cloudHash = canonicalNotebookHash(validation.doc);
  if (cloudHash === savedHash && savedHash !== '') {
    seenRevisions.set(tabId, snapshot);
    return;
  }

  if (canonicalNotebookHash(currentDoc) === cloudHash) {
    seenRevisions.set(tabId, snapshot);
    return;
  }

  const isDirtyOrPending = nbStore.isDirty(tabId) || hasPendingNotebookAutosave(tabId);
  if (!isDirtyOrPending) {
    seenRevisions.set(tabId, snapshot);
    cancelNotebookAutosave(tabId);
    suppressNotebookAutosave(tabId, () => {
      useNotebookStore.getState().replaceNotebookFromRemote(tabId, validation.doc);
      renameHostTab(tabId, validation.doc.title);
    });
    return;
  }

  if (notebookSaveBase(tabId, cloudDoc.id)) {
    // The save merges both edits, and the merged notebook comes back here once nothing is left to save.
    scheduleNotebookAutosave(tabId);
    return;
  }

  if (inFlight.has(tabId)) return;
  inFlight.add(tabId);
  cancelNotebookAutosave(tabId);

  const conflictName = formatConflictName(
    currentDoc.title || cloudDoc.name || tabTitle,
    new Date()
  );
  let keptContent = serializeNotebookV2(currentDoc);
  try {
    let conflictDoc = await createCloudDocumentRecord({
      name: conflictName,
      type: 'notebook',
      content: keptContent,
      connectionId: cloudDoc.connectionId,
      database: cloudDoc.database
    });
    if (isUnmounted() || !getHostDocumentTab(tabId)) return;

    // What was typed while the copy was written is only in the notebook that is replaced below.
    for (;;) {
      const newest = useNotebookStore.getState().notebooks[tabId];
      const newestContent = newest && serializeNotebookV2(newest);
      if (!newestContent || newestContent === keptContent) break;
      conflictDoc = await updateCloudDocumentRecord({
        id: conflictDoc.id,
        content: newestContent,
        baseContent: keptContent
      });
      keptContent = newestContent;
      if (isUnmounted() || !getHostDocumentTab(tabId)) return;
    }

    upsertCloudDocument(conflictDoc);
    pushDocumentConflictNotice({
      documentId: cloudDoc.id,
      conflictCopyId: conflictDoc.id,
      type: 'notebook',
      name: cloudDoc.name,
      conflictCopyName: conflictDoc.name
    });

    // Only apply validation.doc if cloudStore hasn't already moved past this snapshot while
    // createDocument was in flight; if a newer snapshot arrived, let the next effect run handle it.
    const latestCloud = getHostCloudDocuments().find(d => d.id === cloudDoc.id);
    if (
      latestCloud &&
      (latestCloud.updatedAt !== snapshot.updatedAt ||
        latestCloud.content !== snapshot.content ||
        latestCloud.name !== snapshot.name)
    ) {
      return;
    }

    seenRevisions.set(tabId, snapshot);
    suppressNotebookAutosave(tabId, () => {
      useNotebookStore.getState().replaceNotebookFromRemote(tabId, validation.doc);
      renameHostTab(tabId, validation.doc.title);
    });
  } catch (err) {
    log.error('Failed to fork local conflict copy on remote update', err, { tabId });
  } finally {
    inFlight.delete(tabId);
  }
}

const DELETED_NOTEBOOK_MESSAGE =
  'This notebook was not found in your workspace. It may have been deleted on another device.';

interface ReconcileMissingCloudTabArgs {
  tabId: string;
  tabTitle: string;
  cloudDocumentId: string;
  connectionId?: string;
  database?: string;
  seenRevisions: Map<string, SeenCloudRevision>;
  inFlight: Set<string>;
  isUnmounted: () => boolean;
}

async function reconcileMissingCloudTab({
  tabId,
  tabTitle,
  cloudDocumentId,
  connectionId,
  database,
  seenRevisions,
  inFlight,
  isUnmounted
}: ReconcileMissingCloudTabArgs): Promise<void> {
  if (inFlight.has(tabId)) return;
  if (isCloudDocumentBeingDeleted(cloudDocumentId)) return;
  if (isHostSyncOrAuthBusy()) return;

  const initialNbStore = useNotebookStore.getState();
  if (initialNbStore.loadErrors[tabId]) return;
  if (!initialNbStore.notebooks[tabId]) return;

  inFlight.add(tabId);
  try {
    await waitForPendingNotebookFlush(tabId);
    if (isUnmounted()) return;
    const currentTab = getHostDocumentTab(tabId);
    if (!currentTab || notebookTabDocId(currentTab) !== cloudDocumentId) return;
    if (isCloudDocumentBeingDeleted(cloudDocumentId)) return;
    if (isHostSyncOrAuthBusy()) return;
    if (getHostCloudDocuments().some(d => d.id === cloudDocumentId)) return;

    const nbStore = useNotebookStore.getState();
    if (nbStore.loadErrors[tabId] || !nbStore.notebooks[tabId]) return;

    const isDirtyOrPending = nbStore.isDirty(tabId) || hasPendingNotebookAutosave(tabId);
    if (!isDirtyOrPending) {
      seenRevisions.delete(tabId);
      cancelNotebookAutosave(tabId);
      suppressNotebookAutosave(tabId, () => {
        useNotebookStore.getState().setLoadError(tabId, DELETED_NOTEBOOK_MESSAGE);
      });
      return;
    }

    await runWithNotebookFlushBarrier(tabId, async () => {
      if (isUnmounted()) return;
      const latestTab = getHostDocumentTab(tabId);
      if (!latestTab || notebookTabDocId(latestTab) !== cloudDocumentId) return;
      if (isCloudDocumentBeingDeleted(cloudDocumentId)) return;
      if (isHostSyncOrAuthBusy()) return;
      if (getHostCloudDocuments().some(d => d.id === cloudDocumentId)) return;

      const latestNbStore = useNotebookStore.getState();
      const currentDoc = latestNbStore.notebooks[tabId];
      if (!currentDoc || latestNbStore.loadErrors[tabId]) return;

      cancelNotebookAutosave(tabId);

      const snapshotHash = canonicalNotebookHash(currentDoc);
      const title = currentDoc.title.trim() || latestTab.title || tabTitle || 'Untitled Notebook';
      const serialized = serializeNotebookV2(currentDoc);

      try {
        const createdDoc = await createCloudDocumentRecord({
          name: title,
          type: 'notebook',
          content: serialized,
          connectionId,
          database,
          id: cloudDocumentId
        });
        if (isUnmounted() || !getHostDocumentTab(tabId)) return;

        if (createdDoc.id !== cloudDocumentId) {
          setHostTabCloudDocumentId(tabId, createdDoc.id);
        }
        seenRevisions.set(tabId, {
          docId: createdDoc.id,
          updatedAt: createdDoc.updatedAt,
          content: createdDoc.content,
          name: createdDoc.name
        });
        upsertCloudDocument(createdDoc, { clearError: true });

        const latestDoc = useNotebookStore.getState().notebooks[tabId];
        if (latestDoc) {
          if (canonicalNotebookHash(latestDoc) === snapshotHash) {
            useNotebookStore.getState().markSaved(tabId);
          } else {
            useNotebookStore.setState(s => ({
              savedHashes: { ...s.savedHashes, [tabId]: snapshotHash }
            }));
            useNotebookStore.getState().clearSaveError(tabId);
            scheduleNotebookAutosave(tabId);
          }
        }
      } catch (err) {
        log.error('Failed to recreate remotely deleted notebook', err, { tabId });
        useNotebookStore.getState().setSaveError(tabId, errorMessage(err));
      }
    });
  } finally {
    inFlight.delete(tabId);
  }
}

/**
 * Loads the document behind every notebook tab into the notebook store and reconciles
 * incoming remote sync updates for already-open cloud notebook tabs.
 *
 * A tab bound to a file or a cloud document that fails to load gets a load error (with Retry in the
 * editor) and **never** an empty notebook: an empty notebook would be saved over the real one.
 */
export function useNotebookInitializer(authInitialized: boolean) {
  const loadingAuth = useAuthLoading();
  const tabs = useHostTabs();
  const cloudDocs = useCloudDocuments();
  const { hasLoaded: cloudHasLoaded, error: cloudError } = useCloudSyncStatus();
  const loadErrors = useNotebookStore(s => s.loadErrors);

  /** Tabs with a file read or conflict fork in flight. Survives StrictMode re-runs. */
  const inFlightRef = useRef<Set<string>>(new Set());
  /** Last cloud revision seen/applied for each open tabId. */
  const seenCloudRevisionsRef = useRef<Map<string, SeenCloudRevision>>(new Map());
  /** Tracks live mount state across async conflict-copy creations. */
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (!authInitialized || loadingAuth) return;

    let cancelled = false;
    const openTabIds = new Set(tabs.filter(isNotebookHostTab).map(t => t.id));
    for (const tabId of seenCloudRevisionsRef.current.keys()) {
      if (!openTabIds.has(tabId)) seenCloudRevisionsRef.current.delete(tabId);
    }

    const setLoadError = (tabId: string, message: string) => {
      if (canApplyInitialLoad(tabId)) useNotebookStore.getState().setLoadError(tabId, message);
    };

    const syncNotebooks = async () => {
      for (const tab of tabs) {
        if (cancelled) break;
        if (!isNotebookHostTab(tab)) continue;

        const { notebooks, loadErrors: currentLoadErrors } = useNotebookStore.getState();
        if (currentLoadErrors[tab.id]) continue;

        const docId = notebookTabDocId(tab);
        const filePath = notebookTabFilePath(tab);

        if (notebooks[tab.id]) {
          if (docId && cloudHasLoaded) {
            const cloudDoc = cloudDocs.find(d => d.id === docId);
            if (cloudDoc) {
              await reconcileLoadedCloudTab({
                tabId: tab.id,
                tabTitle: tab.title,
                cloudDoc,
                seenRevisions: seenCloudRevisionsRef.current,
                inFlight: inFlightRef.current,
                isUnmounted: () => unmountedRef.current
              });
            } else if (!cloudError) {
              await reconcileMissingCloudTab({
                tabId: tab.id,
                tabTitle: tab.title,
                cloudDocumentId: docId,
                connectionId: tab.connectionId || undefined,
                database: tab.database || undefined,
                seenRevisions: seenCloudRevisionsRef.current,
                inFlight: inFlightRef.current,
                isUnmounted: () => unmountedRef.current
              });
            }
          }
          continue;
        }

        try {
          if (filePath) {
            if (inFlightRef.current.has(tab.id)) continue;
            inFlightRef.current.add(tab.id);
            try {
              const [raw, validateNotebookJson] = await Promise.all([
                readLocalFile(filePath),
                getValidateNotebookJson()
              ]);
              loadInitialFileText(tab.id, tab.title, raw, validateNotebookJson);
            } finally {
              inFlightRef.current.delete(tab.id);
            }
          } else if (docId) {
            if (cloudHasLoaded) {
              const cloudDoc = cloudDocs.find(d => d.id === docId);
              if (!cloudDoc) {
                setLoadError(
                  tab.id,
                  cloudError
                    ? `This notebook could not be loaded from your workspace: ${cloudError}`
                    : DELETED_NOTEBOOK_MESSAGE
                );
              } else if (cloudDoc.content === null || cloudDoc.content === undefined) {
                setLoadError(tab.id, 'The saved copy of this notebook has no content.');
              } else {
                const validateNotebookJson = await getValidateNotebookJson();
                const validation = validateNotebookJson(
                  cloudDoc.content || '{"cells":[]}',
                  'cloud',
                  { documentName: cloudDoc.name }
                );
                if (!validation.ok) {
                  setLoadError(tab.id, validation.error);
                } else if (canApplyInitialLoad(tab.id)) {
                  seenCloudRevisionsRef.current.set(tab.id, {
                    docId: cloudDoc.id,
                    updatedAt: cloudDoc.updatedAt,
                    content: cloudDoc.content,
                    name: cloudDoc.name
                  });
                  useNotebookStore.getState().loadNotebook(tab.id, validation.doc);
                  renameHostTab(tab.id, validation.doc.title);
                }
              }
            } else if (cloudError) {
              setLoadError(tab.id, cloudError);
            }
          } else if (canApplyInitialLoad(tab.id)) {
            useNotebookStore.getState().createNotebook(tab.id, tab.title);
          }
        } catch (err) {
          log.error('Failed to load notebook for tab', err, { tabId: tab.id });
          setLoadError(tab.id, errorMessage(err));
        }
      }
    };

    void syncNotebooks();

    return () => {
      cancelled = true;
    };
  }, [tabs, cloudDocs, cloudHasLoaded, cloudError, loadErrors, authInitialized, loadingAuth]);
}
