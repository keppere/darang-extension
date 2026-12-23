import type React from 'react';
import { useEffect, useRef } from 'react';
import type { MeasureEnv } from '@ext/whiteboard/renderer/core/drawOps';
import type {
  CanvasSize,
  EditorContext,
  EditorMode,
  ViewportState
} from '@ext/whiteboard/renderer/core/editorContext';
import type { WhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { panViewport, zoomViewportByFactor } from '@ext/whiteboard/renderer/core/viewport';
import {
  createWhiteboardCanvasController,
  type WhiteboardCanvasController
} from '@ext/whiteboard/renderer/render/canvasController';
import type { ToolRegistry } from '@ext/whiteboard/renderer/tools/registry';
import type { Gesture } from '@ext/whiteboard/renderer/tools/types';
import { pruneSelectionToScene } from './createEditorContext';
import type { InteractionStoreApi } from './interactionStore';
import { syncCanvasCursor } from './pointerDispatch';
import { fitViewportToScene } from './viewportFit';

export interface ActiveGestureRecord {
  pointerId: number;
  gesture: Gesture;
  isPan: boolean;
  lastScreenPoint: { x: number; y: number };
}

export interface UseWhiteboardCanvasOptions {
  canvasAreaRef: React.RefObject<HTMLDivElement | null>;
  sceneCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  overlayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  activeGestureRef: React.MutableRefObject<ActiveGestureRecord | null>;
  session: WhiteboardSession;
  interactionStore: InteractionStoreApi;
  editorContext: EditorContext;
  tools: ToolRegistry;
  measureEnv: MeasureEnv;
  effectiveMode: EditorMode;
  allowNavigation: boolean;
  isActive: boolean;
  fitInitialViewport?: boolean;
  onSessionSync: (
    readOnly: boolean,
    elementCount: number,
    viewport: ViewportState,
    sceneRevision: number
  ) => void;
  cancelActiveGesture: () => void;
}

export function measureElementSize(el: HTMLElement): CanvasSize {
  const rect = el.getBoundingClientRect();
  const width = rect.width > 0 ? rect.width : el.clientWidth;
  const height = rect.height > 0 ? rect.height : el.clientHeight;
  return { width, height };
}

function normalizeWheelDelta(event: WheelEvent): { dx: number; dy: number } {
  const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1;
  return {
    dx: event.deltaX * multiplier,
    dy: event.deltaY * multiplier
  };
}

function applyWheelNavigation(
  event: WheelEvent,
  canvasArea: HTMLElement,
  session: WhiteboardSession
): void {
  event.preventDefault();
  event.stopPropagation();

  const rect = canvasArea.getBoundingClientRect();
  const screenPoint = {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top
  };
  const viewport = session.getViewport();
  const { dx, dy } = normalizeWheelDelta(event);

  if (event.ctrlKey || event.metaKey) {
    const clamped = Math.max(-250, Math.min(250, dy));
    const factor = Math.exp(-clamped * 0.003);
    session.setViewport(zoomViewportByFactor(viewport, factor, screenPoint));
  } else if (event.shiftKey && dx === 0) {
    session.setViewport(panViewport(viewport, -dy, 0));
  } else {
    session.setViewport(panViewport(viewport, -dx, -dy));
  }
}

function subscribeInteractionPaints(
  interactionStore: InteractionStoreApi,
  controller: WhiteboardCanvasController
): () => void {
  let prevState = interactionStore.getState();
  return interactionStore.subscribe(nextState => {
    const sceneChanged =
      nextState.draftElements !== prevState.draftElements ||
      nextState.editingTextId !== prevState.editingTextId;
    const overlayChanged =
      sceneChanged ||
      nextState.selection !== prevState.selection ||
      nextState.previewElements !== prevState.previewElements ||
      nextState.hoveredElementId !== prevState.hoveredElementId ||
      nextState.marquee !== prevState.marquee ||
      nextState.snapGuides !== prevState.snapGuides ||
      nextState.bindingHighlight !== prevState.bindingHighlight ||
      nextState.rotationFrame !== prevState.rotationFrame;
    prevState = nextState;
    if (sceneChanged || overlayChanged) {
      controller.schedulePaint({ scene: sceneChanged, overlay: overlayChanged });
    }
  });
}

interface LiveCanvasRefValue {
  session: WhiteboardSession;
  editorContext: EditorContext;
  effectiveMode: EditorMode;
  allowNavigation: boolean;
  isActive: boolean;
  fitInitialViewport: boolean;
  onSessionSync: UseWhiteboardCanvasOptions['onSessionSync'];
  cancelActiveGesture: () => void;
}

function tryApplyInitialFit(
  live: LiveCanvasRefValue,
  initialFitDoneRef: React.MutableRefObject<boolean>,
  size: CanvasSize
): void {
  if (
    !live.fitInitialViewport ||
    !live.allowNavigation ||
    initialFitDoneRef.current ||
    size.width <= 0 ||
    size.height <= 0 ||
    live.session.getElements().length === 0
  ) {
    return;
  }
  initialFitDoneRef.current = true;
  fitViewportToScene(live.session, size);
}

function mountCanvasLifecycle(deps: {
  canvasArea: HTMLDivElement;
  sceneCanvas: HTMLCanvasElement;
  overlayCanvas: HTMLCanvasElement;
  session: WhiteboardSession;
  interactionStore: InteractionStoreApi;
  tools: ToolRegistry;
  measureEnv: MeasureEnv;
  activeGestureRef: React.MutableRefObject<ActiveGestureRecord | null>;
  prevSessionRef: React.MutableRefObject<WhiteboardSession>;
  initialFitDoneRef: React.MutableRefObject<boolean>;
  controllerRef: React.MutableRefObject<WhiteboardCanvasController | null>;
  liveRef: React.MutableRefObject<LiveCanvasRefValue>;
}): () => void {
  const {
    canvasArea,
    sceneCanvas,
    overlayCanvas,
    session,
    interactionStore,
    tools,
    measureEnv,
    activeGestureRef,
    prevSessionRef,
    initialFitDoneRef,
    controllerRef,
    liveRef
  } = deps;

  const controller = createWhiteboardCanvasController({
    sceneCanvas,
    overlayCanvas,
    session,
    measureEnv,
    getInteractionState: () => {
      const state = interactionStore.getState();
      return {
        mode: liveRef.current.effectiveMode,
        selection: state.selection,
        draftElements: state.draftElements,
        previewElements: state.previewElements,
        hoveredElementId: state.hoveredElementId,
        marquee: state.marquee,
        snapGuides: state.snapGuides,
        bindingHighlight: state.bindingHighlight,
        rotationFrame: state.rotationFrame,
        editingTextId: state.editingTextId
      };
    }
  });
  controllerRef.current = controller;

  const syncSize = (): void => {
    const nextSize = measureElementSize(canvasArea);
    interactionStore.getState().setCanvasSize(nextSize);
    tryApplyInitialFit(liveRef.current, initialFitDoneRef, nextSize);
    controller.resize(nextSize);
  };
  syncSize();

  let resizeObserver: ResizeObserver | undefined;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => syncSize());
    resizeObserver.observe(canvasArea);
  }

  const unsubscribeInteraction = subscribeInteractionPaints(interactionStore, controller);

  if (prevSessionRef.current !== session) {
    prevSessionRef.current = session;
    initialFitDoneRef.current = false;
    interactionStore.getState().setSelection([]);
    interactionStore.getState().setEditingGroupId(undefined);
    interactionStore.getState().setEditingTextId(undefined);
  }
  tryApplyInitialFit(liveRef.current, initialFitDoneRef, interactionStore.getState().canvasSize);
  liveRef.current.onSessionSync(
    session.isReadOnly(),
    session.getElements().length,
    session.getViewport(),
    session.getSceneRevision()
  );
  pruneSelectionToScene(session, interactionStore);

  const unsubscribeSession = session.subscribe(change => {
    if (change.kind === 'replace') {
      initialFitDoneRef.current = false;
      tryApplyInitialFit(
        liveRef.current,
        initialFitDoneRef,
        interactionStore.getState().canvasSize
      );
    }
    liveRef.current.onSessionSync(
      session.isReadOnly(),
      session.getElements().length,
      session.getViewport(),
      session.getSceneRevision()
    );
    if (
      change.kind === 'commit' ||
      change.kind === 'replace' ||
      change.kind === 'undo' ||
      change.kind === 'redo'
    ) {
      pruneSelectionToScene(session, interactionStore);
    }
    controller.schedulePaint({
      scene: change.kind !== 'readonly',
      overlay: true
    });
  });

  const handleWheel = (event: WheelEvent): void => {
    const live = liveRef.current;
    if (!live.allowNavigation || !live.isActive) return;
    applyWheelNavigation(event, canvasArea, live.session);
  };

  const handleWindowBlur = (): void => {
    interactionStore.getState().setSpacePressed(false);
    const active = activeGestureRef.current;
    if (active) {
      activeGestureRef.current = null;
      if (active.isPan) interactionStore.getState().setIsPanning(false);
      active.gesture.cancel();
    }
    const live = liveRef.current;
    syncCanvasCursor(
      interactionStore,
      tools,
      live.editorContext,
      live.allowNavigation,
      active?.lastScreenPoint
    );
  };

  canvasArea.addEventListener('wheel', handleWheel, { passive: false });
  window.addEventListener('blur', handleWindowBlur);

  return () => {
    const active = activeGestureRef.current;
    if (active) {
      activeGestureRef.current = null;
      active.gesture.cancel();
    }
    tools.get(interactionStore.getState().activeToolId)?.onCancel?.(liveRef.current.editorContext);
    interactionStore.getState().resetTransient();
    canvasArea.removeEventListener('wheel', handleWheel);
    window.removeEventListener('blur', handleWindowBlur);
    resizeObserver?.disconnect();
    unsubscribeInteraction();
    unsubscribeSession();
    controller.dispose();
    controllerRef.current = null;
  };
}

/**
 * Manages the canvas controller, ResizeObserver, non-passive wheel pan/zoom listener,
 * store/session subscriptions, and StrictMode-safe unmount cleanup.
 */
export function useWhiteboardCanvas(options: UseWhiteboardCanvasOptions): void {
  const {
    canvasAreaRef,
    sceneCanvasRef,
    overlayCanvasRef,
    activeGestureRef,
    session,
    interactionStore,
    editorContext,
    tools,
    measureEnv,
    effectiveMode,
    allowNavigation,
    isActive,
    fitInitialViewport = false,
    onSessionSync,
    cancelActiveGesture
  } = options;

  const controllerRef = useRef<WhiteboardCanvasController | null>(null);
  const prevSessionRef = useRef<WhiteboardSession>(session);
  const initialFitDoneRef = useRef(false);
  const liveRef = useRef<LiveCanvasRefValue>({
    session,
    editorContext,
    effectiveMode,
    allowNavigation,
    isActive,
    fitInitialViewport,
    onSessionSync,
    cancelActiveGesture
  });

  useEffect(() => {
    liveRef.current = {
      session,
      editorContext,
      effectiveMode,
      allowNavigation,
      isActive,
      fitInitialViewport,
      onSessionSync,
      cancelActiveGesture
    };
  }, [
    session,
    editorContext,
    effectiveMode,
    allowNavigation,
    isActive,
    fitInitialViewport,
    onSessionSync,
    cancelActiveGesture
  ]);

  useEffect(() => {
    const canvasArea = canvasAreaRef.current;
    const sceneCanvas = sceneCanvasRef.current;
    const overlayCanvas = overlayCanvasRef.current;
    if (!canvasArea || !sceneCanvas || !overlayCanvas) return;

    return mountCanvasLifecycle({
      canvasArea,
      sceneCanvas,
      overlayCanvas,
      session,
      interactionStore,
      tools,
      measureEnv,
      activeGestureRef,
      prevSessionRef,
      initialFitDoneRef,
      controllerRef,
      liveRef
    });
  }, [
    canvasAreaRef,
    sceneCanvasRef,
    overlayCanvasRef,
    activeGestureRef,
    session,
    tools,
    measureEnv,
    interactionStore
  ]);

  useEffect(() => {
    if (!isActive) {
      liveRef.current.cancelActiveGesture();
      interactionStore.getState().setSpacePressed(false);
      return;
    }

    const canvasArea = canvasAreaRef.current;
    const controller = controllerRef.current;
    if (canvasArea && controller) {
      const size = measureElementSize(canvasArea);
      interactionStore.getState().setCanvasSize(size);
      tryApplyInitialFit(liveRef.current, initialFitDoneRef, size);
      controller.resize(size);
      controller.schedulePaint({ scene: true, overlay: true });
    }
  }, [isActive, canvasAreaRef, interactionStore]);

  useEffect(() => {
    if (effectiveMode === 'view') {
      const active = activeGestureRef.current;
      if (active && !active.isPan) {
        const tool = tools.get(interactionStore.getState().activeToolId);
        if (!tool?.allowInViewMode) {
          liveRef.current.cancelActiveGesture();
        }
      }
      const currentTool = tools.get(interactionStore.getState().activeToolId);
      if (!currentTool?.allowInViewMode) {
        currentTool?.onCancel?.(liveRef.current.editorContext);
        const viewTool = tools.list().find(t => Boolean(t.allowInViewMode));
        if (viewTool) {
          interactionStore.getState().setActiveToolId(viewTool.id);
        }
      }
    }
    const live = liveRef.current;
    syncCanvasCursor(interactionStore, tools, live.editorContext, live.allowNavigation);
    controllerRef.current?.schedulePaint({ scene: false, overlay: true });
  }, [effectiveMode, tools, activeGestureRef, interactionStore]);
}
