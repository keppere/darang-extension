import { WHITEBOARD_FORMAT_VERSION, type WhiteboardScene } from '@ext/whiteboard/shared/format';
import { parseScene, serializeScene } from '@ext/whiteboard/shared/parse';
import { utf8ByteLength } from '@shared/utils/utf8Size';
import type { MeasureEnv } from '@ext/whiteboard/renderer/core/drawOps';
import type { WhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { isHostExtensionTabOpen } from '@host/renderer/cloudDocuments';
import { useWhiteboardStore } from '@ext/whiteboard/renderer/whiteboard.store';
import {
  clearStoredWhiteboardViewport,
  loadStoredWhiteboardViewport,
  saveStoredWhiteboardViewport
} from './whiteboardViewportStorage';

export interface ManagedWhiteboardEntry {
  readonly tabId: string;
  session: WhiteboardSession;
  measureEnv: MeasureEnv;
  cloudDocumentId?: string;
  hasStoredViewport: boolean;
  initialFitApplied: boolean;
  unsubscribe: () => void;
  viewportTimer?: ReturnType<typeof setTimeout>;
}

const sessions = new Map<string, ManagedWhiteboardEntry>();
const inFlightCreations = new Map<string, Promise<ManagedWhiteboardEntry | undefined>>();
const releasedTabs = new Set<string>();

function isOpenWhiteboardTab(tabId: string): boolean {
  return isHostExtensionTabOpen(tabId, 'whiteboard');
}

let onSceneMutated: ((tabId: string) => void) | undefined;
let suppressAutosaveDepth = 0;

const VIEWPORT_SAVE_DEBOUNCE_MS = 250;

export function registerWhiteboardSessionMutationHandler(handler: (tabId: string) => void): void {
  onSceneMutated = handler;
}

export function isWhiteboardAutosaveSuppressed(): boolean {
  return suppressAutosaveDepth > 0;
}

export function suppressWhiteboardAutosave<T>(fn: () => T): T {
  suppressAutosaveDepth += 1;
  try {
    return fn();
  } finally {
    suppressAutosaveDepth -= 1;
  }
}

export function getManagedWhiteboard(tabId: string): ManagedWhiteboardEntry | undefined {
  return sessions.get(tabId);
}

export function getAllManagedWhiteboardTabIds(): string[] {
  return [...sessions.keys()];
}

function syncDirtyState(entry: ManagedWhiteboardEntry): void {
  const serialized = serializeScene(entry.session.getScene());
  useWhiteboardStore.getState().setDirtyState(entry.tabId, {
    dirty: entry.session.isDirty(),
    dirtyRevision: entry.session.getDirtyRevision(),
    byteLength: utf8ByteLength(serialized)
  });
}

function scheduleViewportPersist(entry: ManagedWhiteboardEntry): void {
  if (!entry.cloudDocumentId) return;
  if (entry.viewportTimer) clearTimeout(entry.viewportTimer);
  const docId = entry.cloudDocumentId;
  entry.viewportTimer = setTimeout(() => {
    entry.viewportTimer = undefined;
    saveStoredWhiteboardViewport(docId, entry.session.getViewport());
  }, VIEWPORT_SAVE_DEBOUNCE_MS);
}

export interface EnsureWhiteboardSessionOptions {
  scene: WhiteboardScene;
  rawContent: string;
  cloudDocumentId?: string;
  updatedAt?: string;
  readOnly: boolean;
  readOnlyVersion?: number;
}

/**
 * Ensures a host-owned `WhiteboardSession` exists for `tabId`, surviving LRU hot-tab unmounts.
 * Dynamically imports the whiteboard engine and canvas measurer so initial bundle weight stays small.
 */
export async function ensureManagedWhiteboardSession(
  tabId: string,
  options: EnsureWhiteboardSessionOptions
): Promise<ManagedWhiteboardEntry | undefined> {
  if (!isOpenWhiteboardTab(tabId)) {
    return undefined;
  }
  releasedTabs.delete(tabId);
  const existing = sessions.get(tabId);
  if (existing) return existing;

  const inflight = inFlightCreations.get(tabId);
  if (inflight) return inflight;

  const creation = (async () => {
    const [{ createWhiteboardSession }, { createCanvasMeasureEnv }] = await Promise.all([
      import('@ext/whiteboard/renderer/core/session'),
      import('@ext/whiteboard/renderer/render/measureEnv')
    ]);

    if (releasedTabs.has(tabId) || !isOpenWhiteboardTab(tabId)) {
      return undefined;
    }

    const existingAfterLoad = sessions.get(tabId);
    if (existingAfterLoad) return existingAfterLoad;

    const measureEnv = createCanvasMeasureEnv();
    const storedViewport = loadStoredWhiteboardViewport(options.cloudDocumentId);
    const session = createWhiteboardSession({
      scene: options.scene,
      viewport: storedViewport,
      readOnly: options.readOnly,
      env: measureEnv
    });

    const entry: ManagedWhiteboardEntry = {
      tabId,
      session,
      measureEnv,
      cloudDocumentId: options.cloudDocumentId,
      hasStoredViewport: storedViewport !== undefined,
      initialFitApplied: storedViewport !== undefined,
      unsubscribe: () => {}
    };

    entry.unsubscribe = session.subscribe(change => {
      if (change.kind === 'viewport') {
        entry.initialFitApplied = true;
        entry.hasStoredViewport = true;
        scheduleViewportPersist(entry);
        return;
      }

      if (change.kind === 'commit' || change.kind === 'undo' || change.kind === 'redo') {
        syncDirtyState(entry);
        if (!isWhiteboardAutosaveSuppressed()) {
          onSceneMutated?.(tabId);
        }
      }
    });

    sessions.set(tabId, entry);
    useWhiteboardStore.getState().markLoaded(tabId, {
      cloudDocumentId: options.cloudDocumentId,
      savedContent: options.rawContent,
      updatedAt: options.updatedAt,
      byteLength: utf8ByteLength(options.rawContent),
      readOnly: options.readOnly,
      readOnlyVersion: options.readOnlyVersion
    });
    return entry;
  })();

  inFlightCreations.set(tabId, creation);
  try {
    const created = await creation;
    if (releasedTabs.has(tabId) || !isOpenWhiteboardTab(tabId)) {
      releaseWhiteboardSession(tabId);
      return undefined;
    }
    return created;
  } finally {
    if (inFlightCreations.get(tabId) === creation) {
      inFlightCreations.delete(tabId);
    }
  }
}

/**
 * Replaces the open session's scene from a newer remote sync revision, clearing undo history so
 * local undo cannot silently revert another device's committed edits.
 */
export function replaceWhiteboardSceneFromRemote(
  tabId: string,
  scene: WhiteboardScene,
  meta: {
    cloudDocumentId?: string;
    savedContent: string;
    updatedAt?: string;
    readOnly: boolean;
    readOnlyVersion?: number;
  }
): void {
  const entry = sessions.get(tabId);
  if (!entry) return;
  if (meta.cloudDocumentId) entry.cloudDocumentId = meta.cloudDocumentId;
  suppressWhiteboardAutosave(() => {
    entry.session.replaceScene(scene, { readOnly: meta.readOnly });
    entry.session.markSaved();
  });
  useWhiteboardStore.getState().markLoaded(tabId, {
    cloudDocumentId: meta.cloudDocumentId,
    savedContent: meta.savedContent,
    updatedAt: meta.updatedAt,
    byteLength: utf8ByteLength(meta.savedContent),
    readOnly: meta.readOnly,
    readOnlyVersion: meta.readOnlyVersion
  });
}

export function updateManagedWhiteboardCloudDocId(tabId: string, cloudDocumentId: string): void {
  const entry = sessions.get(tabId);
  if (entry) {
    entry.cloudDocumentId = cloudDocumentId;
  }
  useWhiteboardStore.getState().setCloudDocumentId(tabId, cloudDocumentId);
}

/** Parses stored JSON into either loadable scene details or an error message without touching session state. */
export function interpretWhiteboardContent(content: string | null | undefined):
  | {
      status: 'ok' | 'readonly';
      scene: WhiteboardScene;
      readOnlyVersion?: number;
      serialized: string;
    }
  | { status: 'error'; error: string } {
  if (content === null || content === undefined) {
    return { status: 'error', error: 'The saved copy of this whiteboard has no content.' };
  }
  const parsed = parseScene(content);
  if (parsed.kind === 'error') {
    return { status: 'error', error: parsed.error };
  }
  if (parsed.kind === 'readonly') {
    return {
      status: 'readonly',
      scene: parsed.scene,
      readOnlyVersion: parsed.version,
      serialized: content
    };
  }
  return {
    status: 'ok',
    scene: parsed.scene,
    readOnlyVersion:
      parsed.scene.version > WHITEBOARD_FORMAT_VERSION ? parsed.scene.version : undefined,
    serialized: content
  };
}

export function releaseWhiteboardSession(
  tabId: string,
  options?: { clearViewportStorage?: boolean }
): void {
  releasedTabs.add(tabId);
  const entry = sessions.get(tabId);
  if (entry) {
    if (entry.viewportTimer) {
      clearTimeout(entry.viewportTimer);
      entry.viewportTimer = undefined;
    }
    if (entry.cloudDocumentId && options?.clearViewportStorage) {
      clearStoredWhiteboardViewport(entry.cloudDocumentId);
    } else if (entry.cloudDocumentId && entry.hasStoredViewport) {
      saveStoredWhiteboardViewport(entry.cloudDocumentId, entry.session.getViewport());
    }
    entry.unsubscribe();
    sessions.delete(tabId);
  }
  useWhiteboardStore.getState().removeWhiteboard(tabId);
}
