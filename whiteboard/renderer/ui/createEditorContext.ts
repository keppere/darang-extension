import { errorMessage } from '@shared/utils/errors';
import { pasteClipboardText } from '@ext/whiteboard/renderer/actions/clipboard';
import { deleteSelectionFromContext } from '@ext/whiteboard/renderer/actions/delete';
import { serializeClipboardSelection } from '@ext/whiteboard/renderer/core/clipboardData';
import type { MeasureEnv } from '@ext/whiteboard/renderer/core/drawOps';
import type { EditorContext, EditorMode } from '@ext/whiteboard/renderer/core/editorContext';
import type { WhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { sceneToScreen, screenToScene } from '@ext/whiteboard/renderer/core/viewport';
import type { ToolRegistry } from '@ext/whiteboard/renderer/tools/registry';
import type { InteractionStoreApi } from './interactionStore';

export interface CreateEditorContextOptions {
  session: WhiteboardSession;
  interactionStore: InteractionStoreApi;
  tools: ToolRegistry;
  measureEnv: MeasureEnv;
  mode: EditorMode;
  allowNavigation: boolean;
}

/** Remove selection, text-edit and group-edit ids that no longer exist in the session's scene. */
export function pruneSelectionToScene(
  session: WhiteboardSession,
  interactionStore: InteractionStoreApi
): void {
  const elements = session.getElements();
  const existing = new Set(elements.map(el => el.id));
  const state = interactionStore.getState();

  if (state.selection.length > 0) {
    const filtered = state.selection.filter(id => existing.has(id));
    if (filtered.length !== state.selection.length) {
      state.setSelection(filtered);
    }
  }

  if (state.editingTextId !== undefined && !existing.has(state.editingTextId)) {
    state.setEditingTextId(undefined);
  }

  if (state.editingGroupId !== undefined) {
    const groupStillExists = elements.some(
      el => Array.isArray(el.groupIds) && el.groupIds.includes(state.editingGroupId as string)
    );
    if (!groupStillExists) {
      state.setEditingGroupId(undefined);
    }
  }
}

/** Build the `EditorContext` bridge between tools/actions and a mounted board instance. */
export function createWhiteboardEditorContext(options: CreateEditorContextOptions): EditorContext {
  const { session, interactionStore, tools, measureEnv, mode, allowNavigation } = options;
  let idSeq = 0;

  const ctx: EditorContext = {
    mode,
    allowNavigation,

    getScene: () => session.getScene(),
    getElements: () => session.getElements(),
    getElement: id => session.getElement(id),
    getElementDefinition: type => session.elements.get(type),
    getSelection: () => interactionStore.getState().selection,
    getSelectedElements: () => {
      const selectedSet = new Set(interactionStore.getState().selection);
      return session.getElements().filter(el => selectedSet.has(el.id));
    },
    getEditingGroupId: () => interactionStore.getState().editingGroupId,
    getEditingTextId: () => interactionStore.getState().editingTextId,

    getViewport: () => session.getViewport(),
    setViewport: next => {
      if (!allowNavigation) return;
      session.setViewport(next);
    },
    getCanvasSize: () => interactionStore.getState().canvasSize,
    screenToScene: screenPoint => screenToScene(screenPoint, session.getViewport()),
    sceneToScreen: scenePoint => sceneToScreen(scenePoint, session.getViewport()),

    getActiveToolId: () => interactionStore.getState().activeToolId,
    setActiveTool: toolId => {
      const currentId = interactionStore.getState().activeToolId;
      if (currentId === toolId) return;
      const targetTool = tools.get(toolId);
      if (!targetTool) return;
      if (mode === 'view' && !targetTool.allowInViewMode) return;
      tools.get(currentId)?.onDeactivate?.(ctx);
      interactionStore.getState().setActiveToolId(toolId);
    },
    isToolLocked: () => interactionStore.getState().toolLocked,
    setToolLocked: locked => {
      if (mode === 'view') return;
      interactionStore.getState().setToolLocked(locked);
    },
    getCurrentStyle: () => interactionStore.getState().currentStyle,
    setCurrentStyle: patch => {
      interactionStore.getState().patchCurrentStyle(patch);
    },
    getExtraStyle: () => interactionStore.getState().extraStyle,
    getPreviewElements: () => interactionStore.getState().previewElements,

    measureText: input => measureEnv.measureText(input),

    setDraftElements: drafts => interactionStore.getState().setDraftElements(drafts),
    setPreviewElements: elements => interactionStore.getState().setPreviewElements(elements),
    setMarquee: bounds => interactionStore.getState().setMarquee(bounds),
    setSnapGuides: guides => interactionStore.getState().setSnapGuides(guides),
    setHoveredElementId: id => interactionStore.getState().setHoveredElementId(id),
    setBindingHighlight: highlight => interactionStore.getState().setBindingHighlight(highlight),
    setPlacingLinear: placing => interactionStore.getState().setIsPlacingLinear(placing),
    getRotationFrame: () => interactionStore.getState().rotationFrame,
    setRotationFrame: frame => interactionStore.getState().setRotationFrame(frame),
    setSelection: ids => interactionStore.getState().setSelection(ids),
    setEditingGroupId: groupId => interactionStore.getState().setEditingGroupId(groupId),

    commit: (mutator, description) => {
      if (mode === 'view' || session.isReadOnly()) return false;
      if (!session.commit(mutator, description)) return false;
      interactionStore.getState().setNotice(undefined);
      pruneSelectionToScene(session, interactionStore);
      return true;
    },
    showNotice: message => interactionStore.getState().setNotice(message),
    canUndo: () => mode === 'edit' && session.canUndo(),
    canRedo: () => mode === 'edit' && session.canRedo(),
    undo: () => {
      if (mode === 'view') return;
      // Undo while a tool holds an uncommitted draft takes back the draft, not the last committed change.
      if (tools.get(interactionStore.getState().activeToolId)?.onCancel?.(ctx)) return;
      if (session.undo()) {
        pruneSelectionToScene(session, interactionStore);
      }
    },
    redo: () => {
      if (mode === 'view') return;
      tools.get(interactionStore.getState().activeToolId)?.onCancel?.(ctx);
      if (session.redo()) {
        pruneSelectionToScene(session, interactionStore);
      }
    },

    startTextEdit: elementId => {
      if (mode === 'view') return;
      interactionStore.getState().setEditingTextId(elementId);
    },
    finishTextEdit: () => {
      interactionStore.getState().setEditingTextId(undefined);
    },
    nextId: () => {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
      idSeq += 1;
      return `wb-el-${Date.now().toString(36)}-${idSeq}`;
    },
    nextSeed: () => Math.floor(Math.random() * 0x7fff_fffe) + 1,

    copySelection: () => {
      if (mode !== 'edit') return;
      const selection = interactionStore.getState().selection;
      if (selection.length === 0) return;
      const payload = serializeClipboardSelection(session.getElements(), selection);
      interactionStore.getState().setClipboardFallbackText(payload);
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(payload).catch(err => {
          ctx.showNotice?.(`The clipboard could not be written: ${errorMessage(err)}`);
        });
      }
    },
    cutSelection: () => {
      if (mode !== 'edit') return;
      const selection = interactionStore.getState().selection;
      if (selection.length === 0) return;
      ctx.copySelection?.();
      deleteSelectionFromContext(ctx, 'Cut selection');
    },
    paste: () => {
      if (mode !== 'edit') return;
      const applyText = (rawText: string): void => {
        if (!rawText) return;
        pasteClipboardText(ctx, rawText, interactionStore.getState().extraStyle, session.elements);
      };
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        void navigator.clipboard
          .readText()
          .then(text => {
            if (text) {
              applyText(text);
            } else {
              const fallback = interactionStore.getState().clipboardFallbackText;
              if (fallback) applyText(fallback);
            }
          })
          .catch(err => {
            const fallback = interactionStore.getState().clipboardFallbackText;
            if (fallback) applyText(fallback);
            else ctx.showNotice?.(`The clipboard could not be read: ${errorMessage(err)}`);
          });
        return;
      }
      const fallback = interactionStore.getState().clipboardFallbackText;
      if (fallback) applyText(fallback);
    }
  };

  return ctx;
}
