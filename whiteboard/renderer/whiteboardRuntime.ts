import {
  createCloudDocumentRecord,
  getCloudSyncState,
  getHostDocumentTab,
  isCloudDocumentBeingDeleted,
  isHostExtensionTabOpen,
  isHostSyncOrAuthBusy,
  listHostExtensionTabs,
  loadCloudDocuments,
  pushDocumentConflictNotice,
  renameHostTab,
  updateCloudDocumentRecord,
  upsertCloudDocument
} from '@host/renderer/cloudDocuments';
import { useWhiteboardStore } from '@ext/whiteboard/renderer/whiteboard.store';
import type { CloudDocument } from '@shared/types/document.types';
import { areWhiteboardSnapshotsEquivalent } from '@ext/whiteboard/shared/equivalence';
import { createEmptyScene } from '@ext/whiteboard/shared/format';
import { serializeScene } from '@ext/whiteboard/shared/parse';
import { utf8ByteLength } from '@shared/utils/utf8Size';
import { errorMessage } from '@shared/utils/errors';
import { log as rootLog } from '@host/renderer/log';
import {
  commitActiveWhiteboardTextEdit,
  isWhiteboardGestureActive,
  isWhiteboardTextEditing
} from '@ext/whiteboard/renderer/tab/whiteboardEditorBridge';
import {
  ensureManagedWhiteboardSession,
  getManagedWhiteboard,
  interpretWhiteboardContent,
  replaceWhiteboardSceneFromRemote
} from '@ext/whiteboard/renderer/tab/whiteboardSessionRegistry';
import {
  cancelWhiteboardAutosave,
  runWithWhiteboardFlushBarrier,
  scheduleWhiteboardAutosave
} from '@ext/whiteboard/renderer/whiteboardAutosave';

const log = rootLog.child('whiteboard-init');

const DELETED_WHITEBOARD_MESSAGE =
  'This whiteboard was not found in your workspace. It may have been deleted on another device.';

export interface SeenCloudRevision {
  docId: string;
  updatedAt: string;
  content: string;
  name: string;
}

const reloadInFlight = new Map<string, Promise<void>>();

function getOpenWhiteboardTab(tabId: string) {
  const tab = getHostDocumentTab(tabId);
  return tab?.extension?.kind === 'whiteboard' ? tab : undefined;
}

function isOpenWhiteboardTab(tabId: string): boolean {
  return isHostExtensionTabOpen(tabId, 'whiteboard');
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatConflictName(title: string, now: Date): string {
  const base = title.trim() || 'Untitled Whiteboard';
  const stamp = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
  return `${base} (conflict ${stamp})`;
}

function canApplyLoad(tabId: string): boolean {
  const wbStore = useWhiteboardStore.getState();
  const entry = wbStore.entries[tabId];
  return isOpenWhiteboardTab(tabId) && !entry?.loaded && !entry?.loadError;
}

function snapshotOf(cloudDoc: CloudDocument): SeenCloudRevision {
  return {
    docId: cloudDoc.id,
    updatedAt: cloudDoc.updatedAt,
    content: cloudDoc.content,
    name: cloudDoc.name
  };
}

function snapshotsMatch(a: SeenCloudRevision, b: SeenCloudRevision): boolean {
  return (
    a.docId === b.docId &&
    a.updatedAt === b.updatedAt &&
    a.content === b.content &&
    a.name === b.name
  );
}

interface ReconcileLoadedArgs {
  tabId: string;
  cloudDoc: CloudDocument;
  seenRevisions: Map<string, SeenCloudRevision>;
  inFlight: Set<string>;
  deferredRemoteTabs: Set<string>;
  isUnmounted: () => boolean;
}

async function reconcileLoadedCloudWhiteboard({
  tabId,
  cloudDoc,
  seenRevisions,
  inFlight,
  deferredRemoteTabs,
  isUnmounted
}: ReconcileLoadedArgs): Promise<void> {
  if (!getManagedWhiteboard(tabId)) return;

  const initialSnapshot = snapshotOf(cloudDoc);
  const initialSeen = seenRevisions.get(tabId);
  if (initialSeen && snapshotsMatch(initialSeen, initialSnapshot)) {
    deferredRemoteTabs.delete(tabId);
    return;
  }

  if (inFlight.has(tabId)) return;
  inFlight.add(tabId);
  try {
    await runWithWhiteboardFlushBarrier(tabId, async () => {
      if (isUnmounted()) return;
      const latestTab = getOpenWhiteboardTab(tabId);
      if (!latestTab || latestTab.cloudDocumentId !== cloudDoc.id) return;

      const latestCloud = getCloudSyncState().documents.find(d => d.id === cloudDoc.id);
      if (!latestCloud) return;

      const entry = getManagedWhiteboard(tabId);
      if (!entry) return;

      const tabTitle = latestTab.title;
      const snapshot = snapshotOf(latestCloud);
      const seen = seenRevisions.get(tabId);
      if (seen && snapshotsMatch(seen, snapshot)) {
        deferredRemoteTabs.delete(tabId);
        return;
      }

      const parsed = interpretWhiteboardContent(latestCloud.content);
      const currentSerialized = serializeScene(entry.session.getScene());
      const localSnapshot = { name: tabTitle, content: currentSerialized };

      const storeEntry = useWhiteboardStore.getState().entries[tabId];
      const isDirtyOrPending =
        entry.session.isDirty() || isWhiteboardTextEditing(tabId) || Boolean(storeEntry?.saveError);

      if (!seen) {
        seenRevisions.set(tabId, snapshot);
        if (
          storeEntry?.savedContent !== undefined &&
          areWhiteboardSnapshotsEquivalent(
            { name: tabTitle, content: storeEntry.savedContent },
            latestCloud
          )
        ) {
          return;
        }
      }

      if (parsed.status === 'error') {
        seenRevisions.set(tabId, snapshot);
        if (!isDirtyOrPending) {
          cancelWhiteboardAutosave(tabId);
          useWhiteboardStore.getState().setLoadError(tabId, parsed.error);
        }
        return;
      }

      const savedBaselineContent = storeEntry?.savedContent ?? currentSerialized;
      if (
        areWhiteboardSnapshotsEquivalent(
          { name: tabTitle, content: savedBaselineContent },
          latestCloud
        )
      ) {
        seenRevisions.set(tabId, snapshot);
        return;
      }

      if (areWhiteboardSnapshotsEquivalent(localSnapshot, latestCloud)) {
        seenRevisions.set(tabId, snapshot);
        return;
      }

      // Only content matches cleanly while cloud name changed -> update title without losing undo history.
      const onlyRenamedRemotely =
        areWhiteboardSnapshotsEquivalent(
          { name: 'same', content: currentSerialized },
          { name: 'same', content: latestCloud.content }
        ) && latestCloud.name !== tabTitle;

      if (!isDirtyOrPending && onlyRenamedRemotely) {
        seenRevisions.set(tabId, snapshot);
        renameHostTab(tabId, latestCloud.name);
        if (entry.session.isReadOnly() !== (parsed.status === 'readonly')) {
          entry.session.setReadOnly(parsed.status === 'readonly');
        }
        useWhiteboardStore.getState().markSaved(tabId, {
          cloudDocumentId: latestCloud.id,
          savedContent: latestCloud.content,
          updatedAt: latestCloud.updatedAt,
          byteLength: utf8ByteLength(latestCloud.content)
        });
        return;
      }

      if (!isDirtyOrPending) {
        if (isWhiteboardGestureActive(tabId) || isWhiteboardTextEditing(tabId)) {
          deferredRemoteTabs.add(tabId);
          return;
        }
        deferredRemoteTabs.delete(tabId);
        seenRevisions.set(tabId, snapshot);
        cancelWhiteboardAutosave(tabId);
        replaceWhiteboardSceneFromRemote(tabId, parsed.scene, {
          cloudDocumentId: latestCloud.id,
          savedContent: parsed.serialized,
          updatedAt: latestCloud.updatedAt,
          readOnly: parsed.status === 'readonly',
          readOnlyVersion: parsed.readOnlyVersion
        });
        renameHostTab(tabId, latestCloud.name);
        return;
      }

      if (isWhiteboardGestureActive(tabId) || isWhiteboardTextEditing(tabId)) {
        deferredRemoteTabs.add(tabId);
        return;
      }
      deferredRemoteTabs.delete(tabId);
      cancelWhiteboardAutosave(tabId);

      const conflictName = formatConflictName(latestCloud.name || tabTitle, new Date());
      let keptContent = serializeScene(entry.session.getScene());

      try {
        let conflictDoc = await createCloudDocumentRecord({
          name: conflictName,
          type: 'whiteboard',
          content: keptContent,
          connectionId: latestCloud.connectionId,
          database: latestCloud.database
        });
        upsertCloudDocument(conflictDoc);
        if (isUnmounted() || !isOpenWhiteboardTab(tabId)) return;

        // The board can be edited while the copy is written, and those edits are only in the scene that is replaced below.
        for (;;) {
          if (isWhiteboardTextEditing(tabId)) await commitActiveWhiteboardTextEdit(tabId);
          const newestContent = serializeScene(entry.session.getScene());
          if (newestContent === keptContent) break;
          conflictDoc = await updateCloudDocumentRecord({
            id: conflictDoc.id,
            content: newestContent,
            baseContent: keptContent
          });
          keptContent = newestContent;
          if (isUnmounted() || !isOpenWhiteboardTab(tabId)) return;
        }

        upsertCloudDocument(conflictDoc);
        pushDocumentConflictNotice({
          documentId: latestCloud.id,
          conflictCopyId: conflictDoc.id,
          type: 'whiteboard',
          name: latestCloud.name,
          conflictCopyName: conflictDoc.name
        });

        const postConflictCloud = getCloudSyncState().documents.find(d => d.id === latestCloud.id);
        if (postConflictCloud && !snapshotsMatch(snapshotOf(postConflictCloud), snapshot)) {
          return;
        }

        seenRevisions.set(tabId, snapshot);
        replaceWhiteboardSceneFromRemote(tabId, parsed.scene, {
          cloudDocumentId: latestCloud.id,
          savedContent: parsed.serialized,
          updatedAt: latestCloud.updatedAt,
          readOnly: parsed.status === 'readonly',
          readOnlyVersion: parsed.readOnlyVersion
        });
        renameHostTab(tabId, latestCloud.name);
      } catch (err) {
        log.error('Failed to fork whiteboard conflict copy on remote update', err, { tabId });
        scheduleWhiteboardAutosave(tabId);
      }
    });
  } finally {
    inFlight.delete(tabId);
  }
}

interface ReconcileMissingArgs {
  tabId: string;
  tabTitle: string;
  cloudDocumentId: string;
  connectionId?: string;
  database?: string;
  seenRevisions: Map<string, SeenCloudRevision>;
  inFlight: Set<string>;
  isUnmounted: () => boolean;
}

async function reconcileMissingCloudWhiteboard({
  tabId,
  tabTitle,
  cloudDocumentId,
  connectionId,
  database,
  seenRevisions,
  inFlight,
  isUnmounted
}: ReconcileMissingArgs): Promise<void> {
  if (inFlight.has(tabId)) return;
  if (isCloudDocumentBeingDeleted(cloudDocumentId)) return;
  if (isHostSyncOrAuthBusy()) return;

  const entry = getManagedWhiteboard(tabId);
  const storeEntry = useWhiteboardStore.getState().entries[tabId];
  if (!entry || storeEntry?.loadError) return;

  inFlight.add(tabId);
  try {
    await runWithWhiteboardFlushBarrier(tabId, async () => {
      if (isUnmounted()) return;
      const latestTab = getHostDocumentTab(tabId);
      if (!latestTab || latestTab.cloudDocumentId !== cloudDocumentId) return;
      if (isCloudDocumentBeingDeleted(cloudDocumentId)) return;
      if (isHostSyncOrAuthBusy()) return;
      if (getCloudSyncState().documents.some(d => d.id === cloudDocumentId)) return;

      let currentEntry = getManagedWhiteboard(tabId);
      let currentStore = useWhiteboardStore.getState().entries[tabId];
      if (!currentEntry || currentStore?.loadError) return;

      const wasDirtyOrEditing =
        currentEntry.session.isDirty() ||
        isWhiteboardTextEditing(tabId) ||
        Boolean(currentStore?.saveError);

      if (!wasDirtyOrEditing) {
        seenRevisions.delete(tabId);
        cancelWhiteboardAutosave(tabId);
        useWhiteboardStore.getState().setLoadError(tabId, DELETED_WHITEBOARD_MESSAGE);
        return;
      }

      if (isWhiteboardTextEditing(tabId)) {
        await commitActiveWhiteboardTextEdit(tabId);
        if (isUnmounted()) return;
        const postCommitTab = getHostDocumentTab(tabId);
        if (!postCommitTab || postCommitTab.cloudDocumentId !== cloudDocumentId) return;
        if (isCloudDocumentBeingDeleted(cloudDocumentId)) return;
        if (isHostSyncOrAuthBusy()) return;
        if (getCloudSyncState().documents.some(d => d.id === cloudDocumentId)) return;
        currentEntry = getManagedWhiteboard(tabId);
        currentStore = useWhiteboardStore.getState().entries[tabId];
        if (!currentEntry || currentStore?.loadError) return;
        if (!currentEntry.session.isDirty() && !currentStore?.saveError) {
          seenRevisions.delete(tabId);
          cancelWhiteboardAutosave(tabId);
          useWhiteboardStore.getState().setLoadError(tabId, DELETED_WHITEBOARD_MESSAGE);
          return;
        }
      }

      cancelWhiteboardAutosave(tabId);
      const revSnapshot = currentEntry.session.getDirtyRevision();
      const serialized = serializeScene(currentEntry.session.getScene());
      const title = latestTab.title.trim() || tabTitle || 'Untitled Whiteboard';

      try {
        const createdDoc = await createCloudDocumentRecord({
          name: title,
          type: 'whiteboard',
          content: serialized,
          connectionId,
          database,
          id: cloudDocumentId
        });
        if (!createdDoc || isUnmounted() || !isOpenWhiteboardTab(tabId)) {
          return;
        }

        seenRevisions.set(tabId, {
          docId: createdDoc.id,
          updatedAt: createdDoc.updatedAt,
          content: createdDoc.content,
          name: createdDoc.name
        });
        upsertCloudDocument(createdDoc, { clearError: true });

        const liveEntry = getManagedWhiteboard(tabId);
        if (liveEntry) {
          liveEntry.session.markSaved(revSnapshot);
          useWhiteboardStore.getState().markSaved(tabId, {
            cloudDocumentId: createdDoc.id,
            savedContent: serialized,
            updatedAt: createdDoc.updatedAt,
            byteLength: utf8ByteLength(serialized)
          });
          if (liveEntry.session.isDirty()) {
            scheduleWhiteboardAutosave(tabId);
          }
        }
      } catch (err) {
        log.error('Failed to recreate remotely deleted whiteboard', err, { tabId });
        useWhiteboardStore.getState().setSaveError(tabId, errorMessage(err));
      }
    });
  } finally {
    inFlight.delete(tabId);
  }
}

export interface ReloadWhiteboardTabOptions {
  refreshIfMissing?: boolean;
}

/** Reloads a whiteboard tab cleanly from the cloud store (used by Retry and standalone mounts). */
export async function reloadWhiteboardTab(
  tabId: string,
  options: ReloadWhiteboardTabOptions = {}
): Promise<void> {
  const inflight = reloadInFlight.get(tabId);
  if (inflight) return inflight;

  const task = (async () => {
    const tab = getOpenWhiteboardTab(tabId);
    if (!tab) return;
    useWhiteboardStore.getState().setLoadError(tabId, undefined);

    if (!tab.cloudDocumentId) {
      const empty = createEmptyScene();
      await ensureManagedWhiteboardSession(tabId, {
        scene: empty,
        rawContent: serializeScene(empty),
        readOnly: false
      });
      return;
    }

    const { refreshIfMissing = true } = options;
    let cloudDoc = getCloudSyncState().documents.find(d => d.id === tab.cloudDocumentId);
    if (!cloudDoc && refreshIfMissing) {
      await loadCloudDocuments();
      if (!isOpenWhiteboardTab(tabId)) return;
      cloudDoc = getCloudSyncState().documents.find(d => d.id === tab.cloudDocumentId);
    }
    if (!cloudDoc) {
      if (!isOpenWhiteboardTab(tabId)) return;
      useWhiteboardStore
        .getState()
        .setLoadError(tabId, getCloudSyncState().error || DELETED_WHITEBOARD_MESSAGE);
      return;
    }

    const parsed = interpretWhiteboardContent(cloudDoc.content);
    if (parsed.status === 'error') {
      if (!isOpenWhiteboardTab(tabId)) return;
      useWhiteboardStore.getState().setLoadError(tabId, parsed.error);
      return;
    }

    if (!isOpenWhiteboardTab(tabId)) return;
    const existing = getManagedWhiteboard(tabId);
    if (existing) {
      replaceWhiteboardSceneFromRemote(tabId, parsed.scene, {
        cloudDocumentId: cloudDoc.id,
        savedContent: parsed.serialized,
        updatedAt: cloudDoc.updatedAt,
        readOnly: parsed.status === 'readonly',
        readOnlyVersion: parsed.readOnlyVersion
      });
    } else {
      const created = await ensureManagedWhiteboardSession(tabId, {
        scene: parsed.scene,
        rawContent: parsed.serialized,
        cloudDocumentId: cloudDoc.id,
        updatedAt: cloudDoc.updatedAt,
        readOnly: parsed.status === 'readonly',
        readOnlyVersion: parsed.readOnlyVersion
      });
      if (!created || !isOpenWhiteboardTab(tabId)) return;
    }

    const latestDoc = getCloudSyncState().documents.find(d => d.id === cloudDoc.id);
    renameHostTab(tabId, latestDoc?.name ?? cloudDoc.name);
  })();

  reloadInFlight.set(tabId, task);
  try {
    await task;
  } finally {
    if (reloadInFlight.get(tabId) === task) {
      reloadInFlight.delete(tabId);
    }
  }
}

export interface ReconcileAllWhiteboardsArgs {
  seenRevisions: Map<string, SeenCloudRevision>;
  inFlight: Set<string>;
  deferredTabs: Set<string>;
  isCancelled: () => boolean;
  isUnmounted: () => boolean;
}

/** Loads uninitialized open whiteboard tabs and reconciles remote updates, conflicts and deletions. */
export async function reconcileAllWhiteboards({
  seenRevisions,
  inFlight,
  deferredTabs,
  isCancelled,
  isUnmounted
}: ReconcileAllWhiteboardsArgs): Promise<void> {
  const tabs = listHostExtensionTabs('whiteboard');
  const {
    documents: cloudDocs,
    hasLoaded: cloudHasLoaded,
    error: cloudError
  } = getCloudSyncState();

  const openIds = new Set(tabs.map(t => t.id));
  for (const tabId of seenRevisions.keys()) {
    if (!openIds.has(tabId)) seenRevisions.delete(tabId);
  }
  for (const tabId of deferredTabs) {
    if (!openIds.has(tabId)) deferredTabs.delete(tabId);
  }

  for (const tab of tabs) {
    if (isCancelled() || isUnmounted()) break;

    const currentEntry = useWhiteboardStore.getState().entries[tab.id];
    if (currentEntry?.loadError) continue;

    if (getManagedWhiteboard(tab.id)) {
      if (tab.cloudDocumentId && cloudHasLoaded) {
        const cloudDoc = cloudDocs.find(d => d.id === tab.cloudDocumentId);
        if (cloudDoc) {
          await reconcileLoadedCloudWhiteboard({
            tabId: tab.id,
            cloudDoc,
            seenRevisions,
            inFlight,
            deferredRemoteTabs: deferredTabs,
            isUnmounted
          });
        } else if (!cloudError) {
          await reconcileMissingCloudWhiteboard({
            tabId: tab.id,
            tabTitle: tab.title,
            cloudDocumentId: tab.cloudDocumentId,
            connectionId: tab.connectionId || undefined,
            database: tab.database || undefined,
            seenRevisions,
            inFlight,
            isUnmounted
          });
        }
      }
      continue;
    }

    if (inFlight.has(tab.id)) continue;
    inFlight.add(tab.id);
    try {
      if (tab.cloudDocumentId) {
        if (!cloudHasLoaded) continue;
        const cloudDoc = cloudDocs.find(d => d.id === tab.cloudDocumentId);
        if (!cloudDoc) {
          if (canApplyLoad(tab.id)) {
            useWhiteboardStore
              .getState()
              .setLoadError(
                tab.id,
                cloudError
                  ? `This whiteboard could not be loaded from your workspace: ${cloudError}`
                  : DELETED_WHITEBOARD_MESSAGE
              );
          }
          continue;
        }
        const parsed = interpretWhiteboardContent(cloudDoc.content);
        if (parsed.status === 'error') {
          if (canApplyLoad(tab.id)) {
            useWhiteboardStore.getState().setLoadError(tab.id, parsed.error);
          }
          continue;
        }
        if (canApplyLoad(tab.id)) {
          const loadedSnapshot = snapshotOf(cloudDoc);
          const created = await ensureManagedWhiteboardSession(tab.id, {
            scene: parsed.scene,
            rawContent: parsed.serialized,
            cloudDocumentId: cloudDoc.id,
            updatedAt: cloudDoc.updatedAt,
            readOnly: parsed.status === 'readonly',
            readOnlyVersion: parsed.readOnlyVersion
          });
          if (!created || isUnmounted() || !isOpenWhiteboardTab(tab.id)) continue;
          const latestDoc = getCloudSyncState().documents.find(d => d.id === cloudDoc.id);
          const latestName = latestDoc?.name ?? cloudDoc.name;
          const contentUnchanged =
            latestDoc !== undefined &&
            areWhiteboardSnapshotsEquivalent(
              { name: 'same', content: cloudDoc.content },
              { name: 'same', content: latestDoc.content }
            );
          seenRevisions.set(
            tab.id,
            contentUnchanged && latestDoc ? snapshotOf(latestDoc) : loadedSnapshot
          );
          renameHostTab(tab.id, latestName);
        }
      } else if (canApplyLoad(tab.id)) {
        const empty = createEmptyScene();
        await ensureManagedWhiteboardSession(tab.id, {
          scene: empty,
          rawContent: serializeScene(empty),
          readOnly: false
        });
      }
    } catch (err) {
      log.error('Failed to initialize whiteboard tab', err, { tabId: tab.id });
      if (canApplyLoad(tab.id)) {
        useWhiteboardStore.getState().setLoadError(tab.id, errorMessage(err));
      }
    } finally {
      inFlight.delete(tab.id);
    }
  }
}
