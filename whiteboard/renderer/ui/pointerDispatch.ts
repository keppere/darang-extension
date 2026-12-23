import type React from 'react';
import { log as rootLog } from '@host/renderer/log';
import type {
  EditorContext,
  EditorMode,
  PointerButton,
  ScenePointerEvent
} from '@ext/whiteboard/renderer/core/editorContext';
import type { WhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { screenToScene } from '@ext/whiteboard/renderer/core/viewport';
import { startPanGesture } from '@ext/whiteboard/renderer/tools/index';
import type { ToolRegistry } from '@ext/whiteboard/renderer/tools/registry';
import { bestEffortSync } from '@shared/utils/async';
import type { InteractionStoreApi } from './interactionStore';
import { EMPTY_MODIFIERS, isTextInputTarget, readModifiers } from './keyboardDispatch';
import type { ActiveGestureRecord } from './useWhiteboardCanvas';

const log = rootLog.child('whiteboard-pointer');

export interface PointerDispatchDeps {
  isActive: boolean;
  effectiveMode: EditorMode;
  allowNavigation: boolean;
  session: WhiteboardSession;
  interactionStore: InteractionStoreApi;
  editorContext: EditorContext;
  tools: ToolRegistry;
  activeGestureRef: React.MutableRefObject<ActiveGestureRecord | null>;
  focusCanvas: () => void;
  cancelActiveGesture: () => void;
}

/** Recompute and apply the canvas cursor outside an active drag (or after gesture cancellation). */
export function syncCanvasCursor(
  interactionStore: InteractionStoreApi,
  tools: ToolRegistry,
  editorContext: EditorContext,
  allowNavigation: boolean,
  screenPoint: { x: number; y: number } = { x: 0, y: 0 }
): void {
  const state = interactionStore.getState();
  if (state.isPanning) {
    state.setCursor('grabbing');
    return;
  }
  if (state.spacePressed && allowNavigation) {
    state.setCursor('grab');
    return;
  }
  const activeTool = tools.get(state.activeToolId);
  const pointerEvent: ScenePointerEvent = {
    point: editorContext.screenToScene(screenPoint),
    screenPoint,
    button: 'primary',
    modifiers: EMPTY_MODIFIERS
  };
  state.setCursor(activeTool?.getCursor(pointerEvent, editorContext) ?? 'default');
}

function toPointerButton(button: number): PointerButton {
  if (button === 1) return 'middle';
  if (button === 2) return 'secondary';
  return 'primary';
}

function toSceneEvent(
  event: React.PointerEvent<HTMLDivElement> | React.MouseEvent<HTMLDivElement>,
  session: WhiteboardSession
): ScenePointerEvent {
  const rect = event.currentTarget.getBoundingClientRect();
  const screenPoint = {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top
  };
  return {
    point: screenToScene(screenPoint, session.getViewport()),
    screenPoint,
    button: toPointerButton(event.button),
    pressure: 'pressure' in event ? event.pressure : undefined,
    modifiers: readModifiers(event)
  };
}

function refreshCursor(event: ScenePointerEvent, deps: PointerDispatchDeps): void {
  const state = deps.interactionStore.getState();
  if (state.isPanning) {
    state.setCursor('grabbing');
    return;
  }
  if (state.spacePressed && deps.allowNavigation) {
    state.setCursor('grab');
    return;
  }
  const activeTool = deps.tools.get(state.activeToolId);
  state.setCursor(activeTool?.getCursor(event, deps.editorContext) ?? 'default');
}

export function handleCanvasPointerDown(
  event: React.PointerEvent<HTMLDivElement>,
  deps: PointerDispatchDeps
): void {
  if (!deps.isActive || isTextInputTarget(event.target)) return;
  deps.focusCanvas();

  if (deps.interactionStore.getState().editingTextId) {
    deps.editorContext.finishTextEdit(true);
  }
  if (deps.activeGestureRef.current) {
    deps.cancelActiveGesture();
  }

  const sceneEvent = toSceneEvent(event, deps.session);
  const state = deps.interactionStore.getState();
  state.setSuppressNextDoubleClick(false);
  const shouldPan =
    deps.allowNavigation &&
    (sceneEvent.button === 'middle' || (sceneEvent.button === 'primary' && state.spacePressed));

  if (shouldPan) {
    const panGesture = startPanGesture(sceneEvent, deps.editorContext);
    if (panGesture) {
      state.setIsPanning(true);
      state.setCursor('grabbing');
      const target = event.currentTarget;
      bestEffortSync(() => target.setPointerCapture?.(event.pointerId), 'setPointerCapture', log);
      deps.activeGestureRef.current = {
        pointerId: event.pointerId,
        gesture: panGesture,
        isPan: true,
        lastScreenPoint: sceneEvent.screenPoint
      };
    }
    return;
  }

  const activeTool = deps.tools.get(state.activeToolId);
  const gesture = activeTool?.onPointerDown(sceneEvent, deps.editorContext) ?? null;
  if (gesture) {
    const target = event.currentTarget;
    bestEffortSync(() => target.setPointerCapture?.(event.pointerId), 'setPointerCapture', log);
    deps.activeGestureRef.current = {
      pointerId: event.pointerId,
      gesture,
      isPan: false,
      lastScreenPoint: sceneEvent.screenPoint
    };
  }
  refreshCursor(sceneEvent, deps);
}

export function handleCanvasPointerMove(
  event: React.PointerEvent<HTMLDivElement>,
  deps: PointerDispatchDeps
): void {
  if (!deps.isActive) return;
  const sceneEvent = toSceneEvent(event, deps.session);
  const active = deps.activeGestureRef.current;
  if (active && event.pointerId === active.pointerId) {
    active.lastScreenPoint = sceneEvent.screenPoint;
    active.gesture.move(sceneEvent);
    return;
  }

  if (!active) {
    const activeTool = deps.tools.get(deps.interactionStore.getState().activeToolId);
    activeTool?.onPointerMove?.(sceneEvent, deps.editorContext);
    refreshCursor(sceneEvent, deps);
  }
}

function takeActiveGesture(
  pointerId: number,
  deps: PointerDispatchDeps
): ActiveGestureRecord | null {
  const active = deps.activeGestureRef.current;
  if (!active || pointerId !== active.pointerId) return null;
  deps.activeGestureRef.current = null;
  if (active.isPan) {
    deps.interactionStore.getState().setIsPanning(false);
  }
  return active;
}

export function handleCanvasPointerUp(
  event: React.PointerEvent<HTMLDivElement>,
  deps: PointerDispatchDeps
): void {
  const active = takeActiveGesture(event.pointerId, deps);
  if (!active) return;

  const target = event.currentTarget;
  bestEffortSync(
    () => target.releasePointerCapture?.(event.pointerId),
    'releasePointerCapture',
    log
  );

  const sceneEvent = toSceneEvent(event, deps.session);
  const toolBeforeUp = deps.interactionStore.getState().activeToolId;
  active.gesture.up(sceneEvent);
  const toolAfterUp = deps.interactionStore.getState().activeToolId;
  if (!active.isPan && toolBeforeUp !== toolAfterUp && toolAfterUp === 'select') {
    // Finishing a multi-point click switches to Select before the browser fires `dblclick`;
    // suppress that trailing dblclick so Select does not open a text editor.
    deps.interactionStore.getState().setSuppressNextDoubleClick(true);
  }
  refreshCursor(sceneEvent, deps);
}

export function handleCanvasPointerCancel(
  event: React.PointerEvent<HTMLDivElement>,
  deps: PointerDispatchDeps
): void {
  const active = deps.activeGestureRef.current;
  if (!active || event.pointerId !== active.pointerId) return;
  deps.cancelActiveGesture();
  refreshCursor(toSceneEvent(event, deps.session), deps);
}

export function handleCanvasLostPointerCapture(
  event: React.PointerEvent<HTMLDivElement>,
  deps: PointerDispatchDeps
): void {
  const active = takeActiveGesture(event.pointerId, deps);
  if (!active) return;
  active.gesture.cancel();
  syncCanvasCursor(
    deps.interactionStore,
    deps.tools,
    deps.editorContext,
    deps.allowNavigation,
    active.lastScreenPoint
  );
}

export function handleCanvasDoubleClick(
  event: React.MouseEvent<HTMLDivElement>,
  deps: PointerDispatchDeps
): void {
  if (!deps.isActive || isTextInputTarget(event.target)) return;
  if (deps.interactionStore.getState().suppressNextDoubleClick) {
    deps.interactionStore.getState().setSuppressNextDoubleClick(false);
    return;
  }
  if (deps.effectiveMode === 'view') return;
  const sceneEvent = toSceneEvent(event, deps.session);
  const activeTool = deps.tools.get(deps.interactionStore.getState().activeToolId);
  activeTool?.onDoubleClick?.(sceneEvent, deps.editorContext);
}
