import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { MenuItem } from '@host/renderer/ui';
import { log as rootLog } from '@host/renderer/log';
import { pasteClipboardText } from '@ext/whiteboard/renderer/actions/clipboard';
import { deleteSelectionFromContext } from '@ext/whiteboard/renderer/actions/delete';
import { registerBuiltInActions } from '@ext/whiteboard/renderer/actions/index';
import {
  createActionRegistry,
  type ActionRegistry
} from '@ext/whiteboard/renderer/actions/registry';
import { serializeClipboardSelection } from '@ext/whiteboard/renderer/core/clipboardData';
import type { MeasureEnv } from '@ext/whiteboard/renderer/core/drawOps';
import type { EditorMode, ViewportState } from '@ext/whiteboard/renderer/core/editorContext';
import { selectByGroup } from '@ext/whiteboard/renderer/core/grouping';
import {
  isBaseElement,
  resolveSelectableElement
} from '@ext/whiteboard/renderer/core/sceneHelpers';
import type { WhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { screenToScene, zoomToFitBounds } from '@ext/whiteboard/renderer/core/viewport';
import { createCanvasMeasureEnv } from '@ext/whiteboard/renderer/render/measureEnv';
import { registerBuiltInTools } from '@ext/whiteboard/renderer/tools/index';
import { createToolRegistry, type ToolRegistry } from '@ext/whiteboard/renderer/tools/registry';
import { bestEffortSync } from '@shared/utils/async';
import { createWhiteboardEditorContext } from './createEditorContext';
import { createInteractionStore } from './interactionStore';
import {
  dispatchWhiteboardKeyDown,
  dispatchWhiteboardKeyUp,
  isTextInputTarget,
  type KeyboardDispatchDeps
} from './keyboardDispatch';
import {
  handleCanvasDoubleClick,
  handleCanvasLostPointerCapture,
  handleCanvasPointerCancel,
  handleCanvasPointerDown,
  handleCanvasPointerMove,
  handleCanvasPointerUp,
  syncCanvasCursor,
  type PointerDispatchDeps
} from './pointerDispatch';
import { loadStoredStyleDefaults } from './styleDefaults';
import { TextEditorOverlay } from './TextEditorOverlay';
import { useWhiteboardCanvas, type ActiveGestureRecord } from './useWhiteboardCanvas';
import { getSceneContentBounds, hasVisibleSceneContent } from './viewportFit';
import { WhiteboardBottomDock } from './WhiteboardBottomDock';
import { WhiteboardContextMenu } from './WhiteboardContextMenu';
import { WhiteboardNotice } from './WhiteboardNotice';
import { WhiteboardStylePanel } from './WhiteboardStylePanel';

export { fitViewportToScene, isDefaultViewport } from './viewportFit';

const log = rootLog.child('whiteboard');
const CONTEXT_HIT_TOLERANCE_PX = 6;

function isBoardClipboardEventActive(
  event: React.ClipboardEvent,
  isActive: boolean,
  effectiveMode: EditorMode,
  interactionStore: ReturnType<typeof createInteractionStore>,
  root: HTMLDivElement | null
): boolean {
  if (!isActive || effectiveMode !== 'edit') return false;
  if (isTextInputTarget(event.target) || isTextInputTarget(document.activeElement)) return false;
  if (interactionStore.getState().editingTextId !== undefined) return false;
  const active = document.activeElement;
  if (root && active && active !== document.body && !root.contains(active)) {
    return false;
  }
  return true;
}

function selectContextTargetAtPoint(
  session: WhiteboardSession,
  interactionStore: ReturnType<typeof createInteractionStore>,
  clientX: number,
  clientY: number,
  targetEl: HTMLElement
): void {
  if (interactionStore.getState().editingTextId !== undefined) return;
  const rect = targetEl.getBoundingClientRect();
  const scenePoint = screenToScene(
    { x: clientX - rect.left, y: clientY - rect.top },
    session.getViewport()
  );
  const hit = findTopmostElementAt(session, scenePoint);
  if (hit && !interactionStore.getState().selection.includes(hit.id)) {
    const grouped = selectByGroup(session.getElements(), hit.id, {
      editingGroupId: interactionStore.getState().editingGroupId
    });
    interactionStore.getState().setSelection(grouped.selectedIds);
    interactionStore.getState().setEditingGroupId(grouped.editingGroupId);
  }
}

function WhiteboardEmptyHint() {
  return (
    <div
      data-testid="whiteboard-empty-hint"
      className="text-text-muted pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 px-6 pb-28 text-center text-xs @[840px]:pb-14"
    >
      <span className="text-text-secondary font-medium">
        Select a tool (R Rectangle, D Diamond, O Ellipse, A Arrow, T Text, P Pen, S Draw to shape)
        and drag to draw
      </span>
      <span>Space+drag or scroll to pan · Ctrl/Cmd+scroll to zoom</span>
    </div>
  );
}

interface ClipboardHandlerDeps {
  isActive: boolean;
  effectiveMode: EditorMode;
  session: WhiteboardSession;
  interactionStore: ReturnType<typeof createInteractionStore>;
  editorContext: ReturnType<typeof createWhiteboardEditorContext>;
}

function createBoardClipboardHandlers(deps: ClipboardHandlerDeps) {
  const canHandle = (event: React.ClipboardEvent<HTMLDivElement>): boolean =>
    isBoardClipboardEventActive(
      event,
      deps.isActive,
      deps.effectiveMode,
      deps.interactionStore,
      event.currentTarget
    );

  const writeSelectionToClipboard = (event: React.ClipboardEvent<HTMLDivElement>): boolean => {
    const selection = deps.interactionStore.getState().selection;
    if (selection.length === 0) return false;
    const payload = serializeClipboardSelection(deps.session.getElements(), selection);
    deps.interactionStore.getState().setClipboardFallbackText(payload);
    event.preventDefault();
    event.clipboardData?.setData('text/plain', payload);
    return true;
  };

  return {
    onCopy: (event: React.ClipboardEvent<HTMLDivElement>): void => {
      if (!canHandle(event)) return;
      writeSelectionToClipboard(event);
    },
    onCut: (event: React.ClipboardEvent<HTMLDivElement>): void => {
      if (!canHandle(event)) return;
      if (writeSelectionToClipboard(event)) {
        deleteSelectionFromContext(deps.editorContext, 'Cut selection');
      }
    },
    onPaste: (event: React.ClipboardEvent<HTMLDivElement>): void => {
      if (!canHandle(event)) return;
      const rawText = event.clipboardData?.getData('text/plain') ?? '';
      if (!rawText) return;
      event.preventDefault();
      pasteClipboardText(
        deps.editorContext,
        rawText,
        deps.interactionStore.getState().extraStyle,
        deps.session.elements
      );
    }
  };
}

function WhiteboardCanvasSurface({
  canvasAreaRef,
  sceneCanvasRef,
  overlayCanvasRef,
  session,
  editorContext,
  interactionStore,
  isActive,
  cursor,
  showEmptyHint,
  pointerDeps,
  hasContextMenu,
  onCloseContextMenu,
  onContextMenu,
  onActivityChange
}: {
  canvasAreaRef: React.RefObject<HTMLDivElement | null>;
  sceneCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  overlayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  session: WhiteboardSession;
  editorContext: ReturnType<typeof createWhiteboardEditorContext>;
  interactionStore: ReturnType<typeof createInteractionStore>;
  isActive: boolean;
  cursor: string;
  showEmptyHint: boolean;
  pointerDeps: PointerDispatchDeps;
  hasContextMenu: boolean;
  onCloseContextMenu: () => void;
  onContextMenu: (event: React.MouseEvent<HTMLDivElement>) => void;
  onActivityChange: () => void;
}) {
  return (
    <div
      ref={canvasAreaRef}
      tabIndex={isActive ? 0 : -1}
      role="application"
      aria-label="Whiteboard canvas"
      data-testid="whiteboard-canvas-area"
      className="relative h-full w-full overflow-hidden outline-none select-none"
      style={{ cursor }}
      onContextMenu={onContextMenu}
      onPointerDown={event => {
        if (hasContextMenu) onCloseContextMenu();
        handleCanvasPointerDown(event, pointerDeps);
        onActivityChange();
      }}
      onPointerMove={event => handleCanvasPointerMove(event, pointerDeps)}
      onPointerUp={event => {
        handleCanvasPointerUp(event, pointerDeps);
        onActivityChange();
      }}
      onPointerCancel={event => {
        handleCanvasPointerCancel(event, pointerDeps);
        onActivityChange();
      }}
      onLostPointerCapture={event => {
        handleCanvasLostPointerCapture(event, pointerDeps);
        onActivityChange();
      }}
      onDoubleClick={event => handleCanvasDoubleClick(event, pointerDeps)}
    >
      <canvas
        ref={sceneCanvasRef}
        data-testid="whiteboard-scene-canvas"
        className="absolute inset-0 block h-full w-full"
      />
      <canvas
        ref={overlayCanvasRef}
        data-testid="whiteboard-overlay-canvas"
        className="absolute inset-0 block h-full w-full"
      />
      <TextEditorOverlay
        session={session}
        editorContext={editorContext}
        interactionStore={interactionStore}
        isActive={isActive}
      />
      {showEmptyHint && <WhiteboardEmptyHint />}
    </div>
  );
}

export interface WhiteboardInteractionActivity {
  isGestureActive: boolean;
  isEditingText: boolean;
}

export interface WhiteboardProps {
  session: WhiteboardSession;
  mode?: EditorMode;
  allowNavigation?: boolean;
  isActive?: boolean;
  fitInitialViewport?: boolean;
  onInteractionActivityChange?: (activity: WhiteboardInteractionActivity) => void;
  moreMenuItems?: MenuItem[];
  tools?: ToolRegistry;
  actions?: ActionRegistry;
  measureEnv?: MeasureEnv;
  className?: string;
}

function findTopmostElementAt(session: WhiteboardSession, point: { x: number; y: number }) {
  const elements = session.getElements();
  const byId = new Map(elements.map(el => [el.id, el]));
  const tolerance = CONTEXT_HIT_TOLERANCE_PX / session.getViewport().zoom;

  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const el = elements[i];
    const def = session.elements.get(el.type);
    if (!def || !isBaseElement(el)) continue;
    if (def.hitTest(el, point, tolerance)) {
      const target = resolveSelectableElement(el, byId);
      return session.elements.get(target.type) && isBaseElement(target) ? target : el;
    }
  }
  return undefined;
}

function useWhiteboardRegistries(
  session: WhiteboardSession,
  propTools: ToolRegistry | undefined,
  propActions: ActionRegistry | undefined
): { resolvedTools: ToolRegistry; resolvedActions: ActionRegistry } {
  const resolvedTools = useMemo<ToolRegistry>(() => {
    if (propTools) return propTools;
    const registry = createToolRegistry();
    registerBuiltInTools(registry, session.elements);
    return registry;
  }, [propTools, session.elements]);

  const resolvedActions = useMemo<ActionRegistry>(() => {
    if (propActions) return propActions;
    const registry = createActionRegistry();
    registerBuiltInActions(registry, session.elements);
    return registry;
  }, [propActions, session.elements]);

  return { resolvedTools, resolvedActions };
}

function WhiteboardViewportOverlays({
  session,
  editorContext,
  interactionStore,
  resolvedTools,
  resolvedActions,
  effectiveMode,
  viewport,
  canvasSize,
  elementsCount,
  allowNavigation,
  showBackToContent,
  moreMenuItems,
  contextMenuPos,
  canvasAreaRef,
  onFocusCanvas,
  onBackToContent,
  onCloseContextMenu
}: {
  session: WhiteboardSession;
  editorContext: ReturnType<typeof createWhiteboardEditorContext>;
  interactionStore: ReturnType<typeof createInteractionStore>;
  resolvedTools: ToolRegistry;
  resolvedActions: ActionRegistry;
  effectiveMode: EditorMode;
  viewport: ViewportState;
  canvasSize: { width: number; height: number };
  elementsCount: number;
  allowNavigation: boolean;
  showBackToContent: boolean;
  moreMenuItems?: MenuItem[];
  contextMenuPos: { x: number; y: number } | null;
  canvasAreaRef: React.RefObject<HTMLDivElement | null>;
  onFocusCanvas: () => void;
  onBackToContent: () => void;
  onCloseContextMenu: () => void;
}) {
  return (
    <>
      <WhiteboardStylePanel
        ctx={editorContext}
        interactionStore={interactionStore}
        mode={effectiveMode}
        onFocusCanvas={onFocusCanvas}
      />

      <WhiteboardBottomDock
        session={session}
        tools={resolvedTools}
        actions={resolvedActions}
        ctx={editorContext}
        interactionStore={interactionStore}
        mode={effectiveMode}
        viewport={viewport}
        canvasSize={canvasSize}
        elementsCount={elementsCount}
        allowNavigation={allowNavigation}
        showBackToContent={showBackToContent}
        moreMenuItems={moreMenuItems}
        onFocusCanvas={onFocusCanvas}
        onBackToContent={onBackToContent}
      />

      {contextMenuPos && (
        <WhiteboardContextMenu
          x={contextMenuPos.x}
          y={contextMenuPos.y}
          actions={resolvedActions}
          ctx={editorContext}
          mode={effectiveMode}
          finalFocus={canvasAreaRef}
          onClose={onCloseContextMenu}
        />
      )}
    </>
  );
}

function useWhiteboardActivityAndCancel({
  interactionStore,
  resolvedTools,
  editorContext,
  allowNavigation,
  canvasAreaRef,
  activeGestureRef,
  editingTextId,
  onInteractionActivityChange
}: {
  interactionStore: ReturnType<typeof createInteractionStore>;
  resolvedTools: ToolRegistry;
  editorContext: ReturnType<typeof createWhiteboardEditorContext>;
  allowNavigation: boolean;
  canvasAreaRef: React.RefObject<HTMLDivElement | null>;
  activeGestureRef: React.MutableRefObject<ActiveGestureRecord | null>;
  editingTextId: string | undefined;
  onInteractionActivityChange?: (activity: WhiteboardInteractionActivity) => void;
}) {
  const lastActivityRef = useRef<WhiteboardInteractionActivity>({
    isGestureActive: false,
    isEditingText: false
  });

  const emitActivityChange = useCallback((): void => {
    if (!onInteractionActivityChange) return;
    const next: WhiteboardInteractionActivity = {
      isGestureActive: activeGestureRef.current !== null,
      isEditingText: interactionStore.getState().editingTextId !== undefined
    };
    const prev = lastActivityRef.current;
    if (
      prev.isGestureActive !== next.isGestureActive ||
      prev.isEditingText !== next.isEditingText
    ) {
      lastActivityRef.current = next;
      onInteractionActivityChange(next);
    }
  }, [onInteractionActivityChange, interactionStore, activeGestureRef]);

  useEffect(() => {
    emitActivityChange();
  }, [editingTextId, emitActivityChange]);

  const cancelActiveGesture = useCallback((): void => {
    const active = activeGestureRef.current;
    if (!active) return;
    activeGestureRef.current = null;
    if (active.isPan) {
      interactionStore.getState().setIsPanning(false);
    }
    const canvasArea = canvasAreaRef.current;
    if (canvasArea) {
      bestEffortSync(
        () => canvasArea.releasePointerCapture?.(active.pointerId),
        'releasePointerCapture',
        log
      );
    }
    active.gesture.cancel();
    syncCanvasCursor(
      interactionStore,
      resolvedTools,
      editorContext,
      allowNavigation,
      active.lastScreenPoint
    );
    emitActivityChange();
  }, [
    activeGestureRef,
    canvasAreaRef,
    interactionStore,
    resolvedTools,
    editorContext,
    allowNavigation,
    emitActivityChange
  ]);

  return { emitActivityChange, cancelActiveGesture };
}

function useWhiteboardSessionSync(session: WhiteboardSession, mode: EditorMode) {
  const [sessionReadOnly, setSessionReadOnly] = useState(() => session.isReadOnly());
  const [elementsCount, setElementsCount] = useState(() => session.getElements().length);
  const [viewport, setViewport] = useState(() => session.getViewport());
  const [sceneRevision, setSceneRevision] = useState(() => session.getSceneRevision());

  const handleSessionSync = useCallback(
    (
      readOnly: boolean,
      count: number,
      nextViewport: ViewportState,
      nextSceneRevision: number
    ): void => {
      setSessionReadOnly(readOnly);
      setElementsCount(count);
      setViewport(nextViewport);
      setSceneRevision(nextSceneRevision);
    },
    []
  );

  const effectiveMode: EditorMode = sessionReadOnly || mode === 'view' ? 'view' : 'edit';
  return { elementsCount, viewport, sceneRevision, effectiveMode, handleSessionSync };
}

/**
 * Interactive whiteboard canvas component. Each mounted instance keeps its own
 * interaction store, renderer controller, and input state while sharing nothing
 * across boards; document data lives in the host-owned `session`.
 */
export function Whiteboard({
  session,
  mode = 'edit',
  allowNavigation = true,
  isActive = true,
  fitInitialViewport = false,
  onInteractionActivityChange,
  moreMenuItems,
  tools: propTools,
  actions: propActions,
  measureEnv: propMeasureEnv,
  className = ''
}: WhiteboardProps) {
  const { resolvedTools, resolvedActions } = useWhiteboardRegistries(
    session,
    propTools,
    propActions
  );

  const [interactionStore] = useState(() => {
    const defaults = loadStoredStyleDefaults();
    return createInteractionStore({
      currentStyle: defaults.style,
      extraStyle: defaults.extra
    });
  });
  const [defaultMeasureEnv] = useState(() => createCanvasMeasureEnv());
  const measureEnv = propMeasureEnv ?? defaultMeasureEnv;
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null);

  const { elementsCount, viewport, sceneRevision, effectiveMode, handleSessionSync } =
    useWhiteboardSessionSync(session, mode);

  const editorContext = useMemo(
    () =>
      createWhiteboardEditorContext({
        session,
        interactionStore,
        tools: resolvedTools,
        measureEnv,
        mode: effectiveMode,
        allowNavigation
      }),
    [session, interactionStore, resolvedTools, measureEnv, effectiveMode, allowNavigation]
  );

  const cursor = useStore(interactionStore, state => state.cursor);
  const previewCount = useStore(interactionStore, state => state.previewElements.length);
  const canvasSize = useStore(interactionStore, state => state.canvasSize);
  const editingTextId = useStore(interactionStore, state => state.editingTextId);
  const isPlacingLinear = useStore(interactionStore, state => state.isPlacingLinear);

  const canvasAreaRef = useRef<HTMLDivElement>(null);
  const sceneCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const activeGestureRef = useRef<ActiveGestureRecord | null>(null);

  const { emitActivityChange, cancelActiveGesture } = useWhiteboardActivityAndCancel({
    interactionStore,
    resolvedTools,
    editorContext,
    allowNavigation,
    canvasAreaRef,
    activeGestureRef,
    editingTextId,
    onInteractionActivityChange
  });

  useWhiteboardCanvas({
    canvasAreaRef,
    sceneCanvasRef,
    overlayCanvasRef,
    activeGestureRef,
    session,
    interactionStore,
    editorContext,
    tools: resolvedTools,
    measureEnv,
    effectiveMode,
    allowNavigation,
    isActive,
    fitInitialViewport,
    onSessionSync: handleSessionSync,
    cancelActiveGesture
  });

  const focusCanvas = (): void => {
    canvasAreaRef.current?.focus({ preventScroll: true });
  };

  const pointerDeps: PointerDispatchDeps = {
    isActive,
    effectiveMode,
    allowNavigation,
    session,
    interactionStore,
    editorContext,
    tools: resolvedTools,
    activeGestureRef,
    focusCanvas,
    cancelActiveGesture
  };

  const keyboardDeps: KeyboardDispatchDeps = {
    isActive,
    effectiveMode,
    allowNavigation,
    getCanvasArea: () => canvasAreaRef.current,
    interactionStore,
    editorContext,
    tools: resolvedTools,
    actions: resolvedActions,
    getActiveGesture: () => activeGestureRef.current,
    cancelActiveGesture
  };

  const clipboardHandlers = createBoardClipboardHandlers({
    isActive,
    effectiveMode,
    session,
    interactionStore,
    editorContext
  });

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (!isActive) return;
    if (effectiveMode === 'view' && !allowNavigation) return;
    event.preventDefault();
    focusCanvas();
    if (effectiveMode === 'edit') {
      selectContextTargetAtPoint(
        session,
        interactionStore,
        event.clientX,
        event.clientY,
        event.currentTarget
      );
    }
    setContextMenuPos({ x: event.clientX, y: event.clientY });
  };

  const handleBackToContent = (): void => {
    const bounds = getSceneContentBounds(session.getElements(), session.elements);
    if (!bounds) return;
    session.setViewport(zoomToFitBounds(bounds, canvasSize, { maxZoom: 1 }));
    focusCanvas();
  };

  const hasVisibleContent = useMemo(() => {
    void sceneRevision;
    return hasVisibleSceneContent(session.getElements(), session.elements, viewport, canvasSize);
  }, [session, sceneRevision, viewport, canvasSize]);

  const showEmptyHint = effectiveMode === 'edit' && elementsCount === 0 && previewCount === 0;
  const showBackToContent = allowNavigation && elementsCount > 0 && !hasVisibleContent;

  return (
    <div
      data-testid="whiteboard"
      data-mode={effectiveMode}
      className={`bg-bg-app relative flex h-full w-full flex-col overflow-hidden outline-none ${className}`}
      onKeyDown={event => dispatchWhiteboardKeyDown(event, keyboardDeps)}
      onKeyUp={event => dispatchWhiteboardKeyUp(event, keyboardDeps)}
      onCopy={clipboardHandlers.onCopy}
      onCut={clipboardHandlers.onCut}
      onPaste={clipboardHandlers.onPaste}
    >
      <div className="@container relative flex-1 overflow-hidden">
        <WhiteboardCanvasSurface
          canvasAreaRef={canvasAreaRef}
          sceneCanvasRef={sceneCanvasRef}
          overlayCanvasRef={overlayCanvasRef}
          session={session}
          editorContext={editorContext}
          interactionStore={interactionStore}
          isActive={isActive}
          cursor={cursor}
          showEmptyHint={showEmptyHint}
          pointerDeps={pointerDeps}
          hasContextMenu={contextMenuPos !== null}
          onCloseContextMenu={() => setContextMenuPos(null)}
          onContextMenu={handleContextMenu}
          onActivityChange={emitActivityChange}
        />

        <WhiteboardViewportOverlays
          session={session}
          editorContext={editorContext}
          interactionStore={interactionStore}
          resolvedTools={resolvedTools}
          resolvedActions={resolvedActions}
          effectiveMode={effectiveMode}
          viewport={viewport}
          canvasSize={canvasSize}
          elementsCount={elementsCount}
          allowNavigation={allowNavigation}
          showBackToContent={showBackToContent}
          moreMenuItems={moreMenuItems}
          contextMenuPos={contextMenuPos}
          canvasAreaRef={canvasAreaRef}
          onFocusCanvas={focusCanvas}
          onBackToContent={handleBackToContent}
          onCloseContextMenu={() => setContextMenuPos(null)}
        />

        <WhiteboardNotice session={session} interactionStore={interactionStore} />

        {effectiveMode === 'edit' && isPlacingLinear && (
          <div
            data-testid="wb-linear-hint"
            className="bg-bg-elevated border-border text-text-secondary pointer-events-none absolute top-3 left-1/2 z-20 max-w-[calc(100%-24px)] -translate-x-1/2 rounded-md border px-2.5 py-1 text-center text-xs shadow-lg select-none"
          >
            Click to add points · Double-click or Enter to finish · Esc to cancel
          </div>
        )}
      </div>
    </div>
  );
}
