import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { copyAction, cutAction, pasteAction } from './clipboard';
import { deleteAction } from './delete';
import { duplicateAction } from './duplicate';
import { groupAction, ungroupAction } from './group';
import { nudgeActions } from './nudge';
import { redoAction } from './redo';
import { actionRegistry, type ActionRegistry } from './registry';
import { selectAllAction } from './selectAll';
import { toolLockAction } from './toolLock';
import type { ActionDefinition } from './types';
import { undoAction } from './undo';
import { createZoomFitAction, createZoomSelectionAction, zoomResetAction } from './zoom';
import { zorderActions } from './zorder';

export {
  collectSelectionWithLabels,
  copyAction,
  cutAction,
  pasteAction,
  pasteClipboardText,
  type PasteTextStyleDefaults
} from './clipboard';
export { deleteAction, deleteSelectionFromContext } from './delete';
export { duplicateAction } from './duplicate';
export { groupAction, ungroupAction } from './group';
export { nudgeActions } from './nudge';
export { redoAction } from './redo';
export { selectAllAction } from './selectAll';
export { formatShortcut, matchShortcut } from './shortcuts';
export { toolLockAction } from './toolLock';
export { undoAction } from './undo';
export {
  createZoomFitAction,
  createZoomSelectionAction,
  zoomFitAction,
  zoomResetAction,
  zoomSelectionAction
} from './zoom';
export {
  bringForwardAction,
  bringToFrontAction,
  sendBackwardAction,
  sendToBackAction,
  zorderActions
} from './zorder';

/** Build the default built-in actions list. */
export function createBuiltInActions(
  elements: ElementRegistry = elementRegistry
): ActionDefinition[] {
  return [
    undoAction,
    redoAction,
    cutAction,
    copyAction,
    pasteAction,
    duplicateAction,
    deleteAction,
    selectAllAction,
    groupAction,
    ungroupAction,
    ...zorderActions,
    toolLockAction,
    zoomResetAction,
    createZoomFitAction(elements),
    createZoomSelectionAction(elements),
    ...nudgeActions
  ];
}

/** Idempotently register all built-in actions on `registry`. */
export function registerBuiltInActions(
  registry: ActionRegistry = actionRegistry,
  elements: ElementRegistry = elementRegistry
): void {
  for (const action of createBuiltInActions(elements)) {
    if (!registry.has(action.id)) {
      registry.register(action);
    }
  }
}
