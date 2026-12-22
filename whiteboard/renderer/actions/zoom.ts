import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import type { EditorContext } from '@ext/whiteboard/renderer/core/editorContext';
import { unionBounds, type Bounds } from '@ext/whiteboard/renderer/core/geometry';
import { getElementBounds } from '@ext/whiteboard/renderer/core/sceneHelpers';
import { resetZoomAtCenter, zoomToFitBounds } from '@ext/whiteboard/renderer/core/viewport';
import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { ActionDefinition } from './types';

function computeUnionBounds(
  elements: readonly WhiteboardElement[],
  ctx: EditorContext,
  fallbackRegistry: ElementRegistry
): Bounds | undefined {
  const boxes = elements.map(el => {
    const def = ctx.getElementDefinition?.(el.type) ?? fallbackRegistry.get(el.type);
    return getElementBounds(el, def);
  });
  return unionBounds(boxes);
}

export const zoomResetAction: ActionDefinition = {
  id: 'zoom-reset',
  label: 'Reset Zoom (100%)',
  shortcuts: ['Mod+0'],
  surfaces: ['contextMenu'],
  allowInViewMode: true,
  isEnabled: ctx => ctx.allowNavigation,
  isChecked: ctx => Math.abs(ctx.getViewport().zoom - 1) < 0.001,
  run: ctx => {
    if (!ctx.allowNavigation) return;
    ctx.setViewport(resetZoomAtCenter(ctx.getViewport(), ctx.getCanvasSize()));
  }
};

export function createZoomFitAction(
  fallbackElements: ElementRegistry = elementRegistry
): ActionDefinition {
  return {
    id: 'zoom-fit',
    label: 'Zoom to Fit',
    shortcuts: ['Shift+1'],
    surfaces: ['contextMenu'],
    allowInViewMode: true,
    isEnabled: ctx => ctx.allowNavigation && ctx.getElements().length > 0,
    run: ctx => {
      if (!ctx.allowNavigation) return;
      const bounds = computeUnionBounds(ctx.getElements(), ctx, fallbackElements);
      if (!bounds) return;
      ctx.setViewport(zoomToFitBounds(bounds, ctx.getCanvasSize(), { maxZoom: 1 }));
    }
  };
}

export function createZoomSelectionAction(
  fallbackElements: ElementRegistry = elementRegistry
): ActionDefinition {
  return {
    id: 'zoom-selection',
    label: 'Zoom to Selection',
    shortcuts: ['Shift+2'],
    surfaces: ['contextMenu'],
    allowInViewMode: true,
    isEnabled: ctx => ctx.allowNavigation && ctx.getSelection().length > 0,
    run: ctx => {
      if (!ctx.allowNavigation) return;
      const bounds = computeUnionBounds(ctx.getSelectedElements(), ctx, fallbackElements);
      if (!bounds) return;
      ctx.setViewport(zoomToFitBounds(bounds, ctx.getCanvasSize(), { maxZoom: 4 }));
    }
  };
}

export const zoomFitAction: ActionDefinition = createZoomFitAction();
export const zoomSelectionAction: ActionDefinition = createZoomSelectionAction();
