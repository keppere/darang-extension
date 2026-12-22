import type React from 'react';
import { matchShortcut } from '@ext/whiteboard/renderer/actions/shortcuts';
import type { ActionRegistry } from '@ext/whiteboard/renderer/actions/registry';
import type {
  EditorContext,
  EditorMode,
  KeyInput,
  Modifiers
} from '@ext/whiteboard/renderer/core/editorContext';
import { exitGroup, expandSelectionToGroups } from '@ext/whiteboard/renderer/core/grouping';
import { beginTextEditForElement } from '@ext/whiteboard/renderer/core/textEditing';
import type { ToolRegistry } from '@ext/whiteboard/renderer/tools/registry';
import type { Gesture } from '@ext/whiteboard/renderer/tools/types';
import type { InteractionStoreApi } from './interactionStore';

export const EMPTY_MODIFIERS: Modifiers = {
  shift: false,
  ctrl: false,
  meta: false,
  alt: false
};

export interface KeyboardDispatchDeps {
  isActive: boolean;
  effectiveMode: EditorMode;
  allowNavigation: boolean;
  getCanvasArea: () => HTMLElement | null;
  interactionStore: InteractionStoreApi;
  editorContext: EditorContext;
  tools: ToolRegistry;
  actions: ActionRegistry;
  getActiveGesture: () => {
    gesture: Gesture;
    lastScreenPoint: { x: number; y: number };
    isPan: boolean;
  } | null;
  cancelActiveGesture: () => void;
}

export function isTextInputTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export function readModifiers(event: {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): Modifiers {
  return {
    shift: event.shiftKey,
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    alt: event.altKey
  };
}

function toKeyInput(event: React.KeyboardEvent): KeyInput {
  return {
    key: event.key,
    code: event.code,
    modifiers: readModifiers(event),
    repeat: event.repeat
  };
}

/** Dispatch a `keydown` event inside `<Whiteboard>` to active gestures, tools, and actions. */
export function dispatchWhiteboardKeyDown(
  event: React.KeyboardEvent<HTMLDivElement>,
  deps: KeyboardDispatchDeps
): void {
  if (!deps.isActive || event.defaultPrevented || isTextInputTarget(event.target)) return;

  const modifiers = readModifiers(event);
  const activeGesture = deps.getActiveGesture();
  if (activeGesture) {
    activeGesture.gesture.modifiersChanged(modifiers);
  } else if (deps.interactionStore.getState().editingTextId === undefined) {
    const activeTool = deps.tools.get(deps.interactionStore.getState().activeToolId);
    activeTool?.onModifiersChanged?.(modifiers, deps.editorContext);
  }

  if (
    event.key === 'Tab' &&
    event.target === deps.getCanvasArea() &&
    deps.effectiveMode === 'edit'
  ) {
    event.preventDefault();
    return;
  }

  const keyInput = toKeyInput(event);
  if (deps.interactionStore.getState().editingTextId !== undefined) {
    if (event.key === 'Escape') {
      deps.editorContext.finishTextEdit(true);
      event.preventDefault();
      event.stopPropagation();
    }
    return;
  }
  const activeTool = deps.tools.get(deps.interactionStore.getState().activeToolId);

  if (event.key === 'Escape') {
    if (activeGesture) {
      deps.cancelActiveGesture();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (activeTool?.onKeyDown?.(keyInput, deps.editorContext)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const editingGroupId = deps.interactionStore.getState().editingGroupId;
    if (editingGroupId !== undefined) {
      const parentGroupId = exitGroup(deps.editorContext.getElements(), editingGroupId);
      deps.editorContext.setEditingGroupId(parentGroupId);
      const sel = deps.editorContext.getSelection();
      if (sel.length > 0) {
        deps.editorContext.setSelection(
          expandSelectionToGroups(deps.editorContext.getElements(), sel, parentGroupId)
        );
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (deps.interactionStore.getState().selection.length > 0) {
      deps.editorContext.setSelection([]);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
  }

  // Never allow tool switching or destructive actions while a pointer drag is in flight.
  if (activeGesture) return;

  if (
    (event.code === 'Space' || event.key === ' ') &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !(event.target instanceof HTMLButtonElement)
  ) {
    if (deps.allowNavigation) {
      const state = deps.interactionStore.getState();
      state.setSpacePressed(true);
      state.setCursor(state.isPanning ? 'grabbing' : 'grab');
      event.preventDefault();
    }
    return;
  }

  if (activeTool?.onKeyDown?.(keyInput, deps.editorContext)) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }

  if (
    deps.effectiveMode === 'edit' &&
    event.key === 'Enter' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    !(event.target instanceof HTMLButtonElement)
  ) {
    const selected = deps.editorContext.getSelectedElements();
    if (selected.length === 1 && beginTextEditForElement(selected[0], deps.editorContext)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
  }

  for (const action of deps.actions.list()) {
    if (matchShortcut(keyInput, action.shortcuts) && action.isEnabled(deps.editorContext)) {
      if (event.repeat && action.isChecked !== undefined) return;
      action.run(deps.editorContext);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
  }

  if (!event.repeat) {
    for (const tool of deps.tools.list()) {
      if (
        matchShortcut(keyInput, tool.shortcuts) &&
        (deps.effectiveMode === 'edit' || tool.allowInViewMode)
      ) {
        deps.editorContext.setActiveTool(tool.id);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
  }
}

/** Handle `keyup` inside `<Whiteboard>` (modifier updates and Space pan release). */
export function dispatchWhiteboardKeyUp(
  event: React.KeyboardEvent<HTMLDivElement>,
  deps: Pick<
    KeyboardDispatchDeps,
    'interactionStore' | 'editorContext' | 'tools' | 'getActiveGesture'
  >
): void {
  const modifiers = readModifiers(event);
  const activeGesture = deps.getActiveGesture();
  if (activeGesture) {
    activeGesture.gesture.modifiersChanged(modifiers);
  } else if (deps.interactionStore.getState().editingTextId === undefined) {
    const activeTool = deps.tools.get(deps.interactionStore.getState().activeToolId);
    activeTool?.onModifiersChanged?.(modifiers, deps.editorContext);
  }

  if (event.code === 'Space' || event.key === ' ') {
    const state = deps.interactionStore.getState();
    if (state.spacePressed) {
      state.setSpacePressed(false);
      const activeTool = deps.tools.get(state.activeToolId);
      const last = activeGesture?.lastScreenPoint ?? { x: 0, y: 0 };
      const fallbackEvent = {
        point: deps.editorContext.screenToScene(last),
        screenPoint: last,
        button: 'primary' as const,
        modifiers
      };
      state.setCursor(
        state.isPanning
          ? 'grabbing'
          : (activeTool?.getCursor(fallbackEvent, deps.editorContext) ?? 'default')
      );
    }
  }
}
