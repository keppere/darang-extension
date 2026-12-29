import type {
  AiActionHandler,
  ExtensionAiOutcome,
  ExtensionAiRunContext
} from '@host/renderer/aiActions';
import {
  getHostTabs,
  openHostExtensionTab,
  type HostDocumentTab
} from '@host/renderer/cloudDocuments';
import type { WhiteboardAction } from '@ext/whiteboard/shared/ai';
import { createEmptyScene, type WhiteboardScene } from '@ext/whiteboard/shared/format';
import { serializeScene } from '@ext/whiteboard/shared/parse';
import { reloadWhiteboardTab } from '@ext/whiteboard/renderer/useWhiteboardInitializer';
import {
  commitActiveWhiteboardTextEdit,
  getWhiteboardCanvasAreaSize,
  isWhiteboardTextEditing
} from '@ext/whiteboard/renderer/tab/whiteboardEditorBridge';
import {
  ensureManagedWhiteboardSession,
  getManagedWhiteboard,
  type ManagedWhiteboardEntry
} from '@ext/whiteboard/renderer/tab/whiteboardSessionRegistry';
import { fitViewportToScene } from '@ext/whiteboard/renderer/ui/viewportFit';
import { useWhiteboardStore } from '@ext/whiteboard/renderer/whiteboard.store';
import { scheduleWhiteboardAutosave } from '@ext/whiteboard/renderer/whiteboardAutosave';
import {
  addElementsToScene,
  clearWhiteboardScene,
  deleteElementsFromScene,
  groupElementsInScene,
  updateElementsInScene,
  type WhiteboardAiOpsDeps
} from './whiteboardAiOps';

let fallbackIdSeq = 0;

function nextElementId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  fallbackIdSeq += 1;
  return `wb-ai-${Date.now().toString(36)}-${fallbackIdSeq}`;
}

function nextElementSeed(): number {
  return Math.floor(Math.random() * 0x7fff_fffe) + 1;
}

function isWhiteboardTab(tab: HostDocumentTab): boolean {
  return tab.extension?.kind === 'whiteboard';
}

function resolveExistingWhiteboardTabId(
  requestedTabId: string | undefined,
  ctx: ExtensionAiRunContext
): string | undefined {
  const tabs = getHostTabs();
  if (requestedTabId) {
    return tabs.some(t => t.id === requestedTabId && isWhiteboardTab(t))
      ? requestedTabId
      : undefined;
  }
  if (ctx.activeTab && tabs.some(t => t.id === ctx.activeTab!.id && isWhiteboardTab(t))) {
    return ctx.activeTab.id;
  }
  return tabs.find(isWhiteboardTab)?.id;
}

async function ensureEditableSession(tabId: string): Promise<ManagedWhiteboardEntry> {
  if (!getManagedWhiteboard(tabId)) {
    await reloadWhiteboardTab(tabId, { refreshIfMissing: false });
  }
  if (!getManagedWhiteboard(tabId)) {
    const storeEntry = useWhiteboardStore.getState().entries[tabId];
    if (storeEntry?.loadError) {
      throw new Error(`Cannot edit whiteboard: ${storeEntry.loadError}`);
    }
    const empty = createEmptyScene();
    await ensureManagedWhiteboardSession(tabId, {
      scene: empty,
      rawContent: serializeScene(empty),
      readOnly: false
    });
  }

  const entry = getManagedWhiteboard(tabId);
  if (!entry) {
    const storeEntry = useWhiteboardStore.getState().entries[tabId];
    throw new Error(storeEntry?.loadError ?? 'Whiteboard tab could not be loaded.');
  }
  if (entry.session.isReadOnly()) {
    throw new Error('This whiteboard is read-only and cannot be modified.');
  }
  if (isWhiteboardTextEditing(tabId)) {
    await commitActiveWhiteboardTextEdit(tabId);
  }
  return entry;
}

function opsDepsFor(entry: ManagedWhiteboardEntry): WhiteboardAiOpsDeps {
  return {
    elements: entry.session.elements,
    measureEnv: entry.measureEnv,
    nextId: nextElementId,
    nextSeed: nextElementSeed
  };
}

/** A change the board has no room for must not be reported as done. */
function commitOrThrow(
  entry: ManagedWhiteboardEntry,
  mutator: (scene: WhiteboardScene) => WhiteboardScene,
  description: string
): void {
  let problem: string | undefined;
  const unsubscribe = entry.session.subscribeRefused(reason => {
    problem = reason;
  });
  try {
    entry.session.commit(mutator, description);
  } finally {
    unsubscribe();
  }
  if (problem) throw new Error(problem);
}

function fitIfMounted(entry: ManagedWhiteboardEntry, tabId: string): void {
  const size = getWhiteboardCanvasAreaSize(tabId);
  if (size) {
    fitViewportToScene(entry.session, size);
  }
}

export async function runWhiteboardAiAction(
  action: WhiteboardAction,
  ctx: ExtensionAiRunContext
): Promise<ExtensionAiOutcome> {
  switch (action.type) {
    case 'create_whiteboard': {
      const title = action.title.trim() || 'AI Whiteboard';
      const tabId = openHostExtensionTab('whiteboard', { docId: '' }, { title });
      const entry = await ensureEditableSession(tabId);
      let elementIds: string[] = [];
      if (action.elements && action.elements.length > 0) {
        commitOrThrow(
          entry,
          scene => {
            const result = addElementsToScene(scene, action.elements!, opsDepsFor(entry));
            elementIds = result.elementIds;
            return result.scene;
          },
          'AI add whiteboard elements'
        );
        scheduleWhiteboardAutosave(tabId);
        fitIfMounted(entry, tabId);
      }
      return { tabId, elementIds };
    }

    case 'add_whiteboard_elements': {
      let tabId = resolveExistingWhiteboardTabId(action.tabId, ctx);
      if (!tabId) {
        tabId = openHostExtensionTab('whiteboard', { docId: '' }, { title: 'AI Whiteboard' });
      }
      const entry = await ensureEditableSession(tabId);
      const wasEmpty = entry.session.getElements().length === 0;
      let elementIds: string[] = [];
      commitOrThrow(
        entry,
        scene => {
          const result = addElementsToScene(scene, action.elements, opsDepsFor(entry));
          elementIds = result.elementIds;
          return result.scene;
        },
        'AI add whiteboard elements'
      );
      scheduleWhiteboardAutosave(tabId);
      if (wasEmpty) {
        fitIfMounted(entry, tabId);
      }
      return { tabId, elementIds };
    }

    case 'update_whiteboard_elements': {
      const tabId = resolveExistingWhiteboardTabId(action.tabId, ctx);
      if (!tabId) {
        throw new Error(
          action.tabId
            ? `Whiteboard tab "${action.tabId}" was not found.`
            : 'No whiteboard tab is open to update.'
        );
      }
      const entry = await ensureEditableSession(tabId);
      let updatedIds: string[] = [];
      commitOrThrow(
        entry,
        scene => {
          const result = updateElementsInScene(scene, action.updates, opsDepsFor(entry));
          updatedIds = result.updatedIds;
          return result.scene;
        },
        'AI update whiteboard elements'
      );
      scheduleWhiteboardAutosave(tabId);
      return { tabId, updatedIds };
    }

    case 'delete_whiteboard_elements': {
      const tabId = resolveExistingWhiteboardTabId(action.tabId, ctx);
      if (!tabId) {
        throw new Error(
          action.tabId
            ? `Whiteboard tab "${action.tabId}" was not found.`
            : 'No whiteboard tab is open to delete elements from.'
        );
      }
      const entry = await ensureEditableSession(tabId);
      let deletedCount = 0;
      commitOrThrow(
        entry,
        scene => {
          const result = deleteElementsFromScene(scene, action.elementIds);
          deletedCount = result.deletedCount;
          return result.scene;
        },
        'AI delete whiteboard elements'
      );
      scheduleWhiteboardAutosave(tabId);
      return { tabId, deletedCount };
    }

    case 'group_whiteboard_elements': {
      const tabId = resolveExistingWhiteboardTabId(action.tabId, ctx);
      if (!tabId) {
        throw new Error(
          action.tabId
            ? `Whiteboard tab "${action.tabId}" was not found.`
            : 'No whiteboard tab is open to group elements on.'
        );
      }
      const entry = await ensureEditableSession(tabId);
      let groupId: string | undefined;
      commitOrThrow(
        entry,
        scene => {
          const result = groupElementsInScene(
            scene,
            action.elementIds,
            action.action,
            opsDepsFor(entry)
          );
          groupId = result.groupId;
          return result.scene;
        },
        `AI ${action.action} whiteboard elements`
      );
      scheduleWhiteboardAutosave(tabId);
      return { tabId, ...(groupId ? { groupId } : {}) };
    }

    case 'clear_whiteboard': {
      const tabId = resolveExistingWhiteboardTabId(action.tabId, ctx);
      if (!tabId) {
        throw new Error(
          action.tabId
            ? `Whiteboard tab "${action.tabId}" was not found.`
            : 'No whiteboard tab is open to clear.'
        );
      }
      const entry = await ensureEditableSession(tabId);
      let clearedCount = 0;
      commitOrThrow(
        entry,
        scene => {
          const result = clearWhiteboardScene(scene);
          clearedCount = result.clearedCount;
          return result.scene;
        },
        'AI clear whiteboard'
      );
      if (clearedCount > 0) {
        scheduleWhiteboardAutosave(tabId);
      }
      return { tabId, clearedCount };
    }

    default:
      return action satisfies never;
  }
}

export const createWhiteboardAiHandler: AiActionHandler<'create_whiteboard'> = {
  describe: action => (action.title ? `Create Whiteboard: ${action.title}` : 'Create Whiteboard'),
  sqlThatWillRun: () => [],
  run: (action, ctx) => runWhiteboardAiAction(action, ctx)
};

export const addWhiteboardElementsAiHandler: AiActionHandler<'add_whiteboard_elements'> = {
  describe: action =>
    `Add ${action.elements.length} Whiteboard Element${action.elements.length === 1 ? '' : 's'}`,
  sqlThatWillRun: () => [],
  run: (action, ctx) => runWhiteboardAiAction(action, ctx)
};

export const updateWhiteboardElementsAiHandler: AiActionHandler<'update_whiteboard_elements'> = {
  describe: action =>
    `Update ${action.updates.length} Whiteboard Element${action.updates.length === 1 ? '' : 's'}`,
  sqlThatWillRun: () => [],
  run: (action, ctx) => runWhiteboardAiAction(action, ctx)
};

export const deleteWhiteboardElementsAiHandler: AiActionHandler<'delete_whiteboard_elements'> = {
  describe: action =>
    `Delete ${action.elementIds.length} Whiteboard Element${action.elementIds.length === 1 ? '' : 's'}`,
  sqlThatWillRun: () => [],
  run: (action, ctx) => runWhiteboardAiAction(action, ctx)
};

export const groupWhiteboardElementsAiHandler: AiActionHandler<'group_whiteboard_elements'> = {
  describe: action =>
    action.action === 'ungroup' ? 'Ungroup Whiteboard Elements' : 'Group Whiteboard Elements',
  sqlThatWillRun: () => [],
  run: (action, ctx) => runWhiteboardAiAction(action, ctx)
};

export const clearWhiteboardAiHandler: AiActionHandler<'clear_whiteboard'> = {
  describe: () => 'Clear Whiteboard',
  sqlThatWillRun: () => [],
  run: (action, ctx) => runWhiteboardAiAction(action, ctx)
};
