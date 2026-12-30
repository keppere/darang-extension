import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useStore } from 'zustand';
import type { TextElement } from '@ext/whiteboard/shared/format';
import { textLimitProblem } from '@ext/whiteboard/renderer/core/boardLimits';
import type { EditorContext } from '@ext/whiteboard/renderer/core/editorContext';
import { toWorldPoint } from '@ext/whiteboard/renderer/core/geometry';
import { replaceElementsInScene } from '@ext/whiteboard/renderer/core/sceneHelpers';
import type { WhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import {
  buildCommittedTextElement,
  computeTextEditorBox
} from '@ext/whiteboard/renderer/core/textEditing';
import { sceneToScreen } from '@ext/whiteboard/renderer/core/viewport';
import { getWhiteboardFontFamily } from '@ext/whiteboard/renderer/render/measureEnv';
import { getWhiteboardPalette } from '@ext/whiteboard/renderer/render/theme';
import type { createInteractionStore } from './interactionStore';

export interface TextEditorOverlayProps {
  session: WhiteboardSession;
  editorContext: EditorContext;
  interactionStore: ReturnType<typeof createInteractionStore>;
  isActive?: boolean;
}

interface ActiveTextEditSession {
  elementId: string;
  initialEl: TextElement;
  isNew: boolean;
  draftText: string;
  finalized: boolean;
}

function isTextElement(el: unknown): el is TextElement {
  return typeof el === 'object' && el !== null && (el as { type?: unknown }).type === 'text';
}

function findEditElement(
  editingTextId: string,
  session: WhiteboardSession,
  interactionStore: ReturnType<typeof createInteractionStore>
): { element: TextElement; isNew: boolean } | undefined {
  const existing = session.getElement(editingTextId);
  if (existing && isTextElement(existing)) {
    return { element: existing, isNew: false };
  }
  const preview = interactionStore.getState().previewElements.find(el => el.id === editingTextId);
  if (preview && isTextElement(preview)) {
    return { element: preview, isNew: true };
  }
  return undefined;
}

function finalizeTextEditSession(
  edit: ActiveTextEditSession,
  shouldCommit: boolean,
  session: WhiteboardSession,
  editorContext: EditorContext,
  interactionStore: ReturnType<typeof createInteractionStore>
): void {
  if (edit.finalized) return;
  edit.finalized = true;

  // Read the latest element before clearing previewElements so mid-edit style updates persist
  const latestEl =
    findEditElement(edit.elementId, session, interactionStore)?.element ?? edit.initialEl;

  if (edit.isNew) {
    editorContext.setPreviewElements([]);
  }
  if (!shouldCommit) return;

  if (edit.draftText.trim().length === 0) {
    if (!edit.isNew) {
      editorContext.commit(
        scene => ({
          ...scene,
          elements: scene.elements.filter(el => el.id !== edit.elementId)
        }),
        'Delete empty text'
      );
      const remainingSelection = editorContext.getSelection().filter(id => id !== edit.elementId);
      if (remainingSelection.length !== editorContext.getSelection().length) {
        editorContext.setSelection(remainingSelection);
      }
    }
    return;
  }

  if (!edit.isNew && edit.draftText === latestEl.text) {
    return;
  }

  const finalElement = buildCommittedTextElement(
    latestEl,
    edit.draftText,
    session.getElements(),
    session.elements,
    editorContext.measureText
  );

  if (edit.isNew) {
    editorContext.commit(
      scene => ({ ...scene, elements: [...scene.elements, finalElement] }),
      finalElement.containerId ? 'Add label' : 'Create text'
    );
    editorContext.setSelection([finalElement.containerId ?? finalElement.id]);
    return;
  }

  editorContext.commit(
    scene => replaceElementsInScene(scene, new Map([[edit.elementId, finalElement]])),
    'Edit text'
  );
}

function useSessionOverlayState(session: WhiteboardSession) {
  const viewport = useSyncExternalStore(
    listener => session.subscribe(listener),
    () => session.getViewport(),
    () => session.getViewport()
  );
  const sceneRevision = useSyncExternalStore(
    listener => session.subscribe(listener),
    () => session.getSceneRevision(),
    () => session.getSceneRevision()
  );
  const isReadOnly = useSyncExternalStore(
    listener => session.subscribe(listener),
    () => session.isReadOnly(),
    () => session.isReadOnly()
  );
  return { viewport, sceneRevision, isReadOnly };
}

function useActiveTextEditSync(
  editingTextId: string | undefined,
  isActive: boolean,
  isReadOnly: boolean,
  session: WhiteboardSession,
  editorContext: EditorContext,
  interactionStore: ReturnType<typeof createInteractionStore>,
  onResetDraft: () => void
) {
  const activeEditRef = useRef<ActiveTextEditSession | null>(null);
  const isComposingRef = useRef(false);
  const latestDepsRef = useRef({ session, editorContext, onResetDraft });
  const lastEditContextRef = useRef<EditorContext | null>(null);

  useLayoutEffect(() => {
    latestDepsRef.current = { session, editorContext, onResetDraft };
  }, [session, editorContext, onResetDraft]);

  useEffect(() => {
    const unsubscribe = interactionStore.subscribe((nextState, prevState) => {
      if (nextState.editingTextId !== prevState.editingTextId) {
        latestDepsRef.current.onResetDraft();
      }
      if (
        prevState.editingTextId !== undefined &&
        nextState.editingTextId !== prevState.editingTextId
      ) {
        const active = activeEditRef.current;
        if (active && active.elementId === prevState.editingTextId) {
          activeEditRef.current = null;
          finalizeTextEditSession(
            active,
            true,
            latestDepsRef.current.session,
            latestDepsRef.current.editorContext,
            interactionStore
          );
        }
      }
    });

    return () => {
      unsubscribe();
      const active = activeEditRef.current;
      if (active && !active.finalized) {
        activeEditRef.current = null;
        finalizeTextEditSession(
          active,
          true,
          latestDepsRef.current.session,
          latestDepsRef.current.editorContext,
          interactionStore
        );
      }
    };
  }, [interactionStore]);

  useEffect(() => {
    isComposingRef.current = false;
    if (!editingTextId) {
      activeEditRef.current = null;
      return;
    }

    const found = findEditElement(editingTextId, session, interactionStore);
    if (!found) {
      activeEditRef.current = null;
      return;
    }

    activeEditRef.current = {
      elementId: editingTextId,
      initialEl: found.element,
      isNew: found.isNew,
      draftText: found.element.text,
      finalized: false
    };
  }, [editingTextId, session, interactionStore]);

  useEffect(() => {
    if (isActive && !isReadOnly && editorContext.mode === 'edit') {
      lastEditContextRef.current = editorContext;
      return;
    }

    const active = activeEditRef.current;
    if (active && !active.finalized) {
      activeEditRef.current = null;
      const commitCtx = lastEditContextRef.current ?? editorContext;
      finalizeTextEditSession(active, true, session, commitCtx, interactionStore);
      commitCtx.finishTextEdit(true);
    }
  }, [isActive, isReadOnly, editorContext, session, interactionStore]);

  return { activeEditRef, isComposingRef };
}

/**
 * Canvas-transformed `<textarea>` overlay for creating and editing standalone text
 * and shape/arrow labels. Safe under IME composition, commits at most one history entry
 * on finish (`Escape`, `Ctrl/Cmd+Enter`, pointer-down outside, `ctx.finishTextEdit`, or unmount),
 * and discards empty text.
 */
export function TextEditorOverlay({
  session,
  editorContext,
  interactionStore,
  isActive = true
}: TextEditorOverlayProps) {
  const editingTextId = useStore(interactionStore, state => state.editingTextId);
  useStore(interactionStore, state => state.previewElements);
  const { viewport, sceneRevision, isReadOnly } = useSessionOverlayState(session);
  void sceneRevision;
  const [draftState, setDraftState] = useState<{ id: string; text: string } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const { activeEditRef, isComposingRef } = useActiveTextEditSync(
    editingTextId,
    isActive,
    isReadOnly,
    session,
    editorContext,
    interactionStore,
    () => setDraftState(null)
  );

  useEffect(() => {
    if (!editingTextId || !isActive || isReadOnly || editorContext.mode === 'view') return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus({ preventScroll: true });
    if (textarea.value.length > 0) {
      textarea.select();
    }
  }, [editingTextId, isActive, isReadOnly, editorContext.mode]);

  useEffect(() => {
    if (!editingTextId || !isActive || isReadOnly || editorContext.mode === 'view') return;
    const textarea = textareaRef.current;
    if (!textarea) return;

    const handleBridgeCommit = () => {
      const active = activeEditRef.current;
      if (active && active.elementId === editingTextId && !active.finalized) {
        activeEditRef.current = null;
        finalizeTextEditSession(active, true, session, editorContext, interactionStore);
        setDraftState(null);
        editorContext.finishTextEdit(true);
      }
    };

    textarea.addEventListener('whiteboard:commit-text-edit', handleBridgeCommit);
    return () => {
      textarea.removeEventListener('whiteboard:commit-text-edit', handleBridgeCommit);
    };
  }, [
    editingTextId,
    isActive,
    isReadOnly,
    editorContext,
    session,
    interactionStore,
    activeEditRef
  ]);

  if (!editingTextId || !isActive || isReadOnly || editorContext.mode === 'view') {
    return null;
  }

  const found = findEditElement(editingTextId, session, interactionStore);
  if (!found) {
    return null;
  }

  const initialEl = found.element;
  const currentText = draftState?.id === editingTextId ? draftState.text : initialEl.text;
  const box = computeTextEditorBox(
    initialEl,
    currentText,
    session.getElements(),
    session.elements,
    editorContext.measureText
  );

  const worldTopLeft =
    box.angle !== 0
      ? toWorldPoint(
          { x: 0, y: 0 },
          { x: box.x, y: box.y, width: box.width, height: box.height },
          box.angle
        )
      : { x: box.x, y: box.y };
  const screenTopLeft = sceneToScreen(worldTopLeft, viewport);
  const palette = getWhiteboardPalette();
  const fontFamily = getWhiteboardFontFamily(initialEl.font);
  const rotationTransform = box.angle !== 0 ? ` rotate(${box.angle}rad)` : '';

  const updateDraft = (nextText: string): void => {
    const problem = textLimitProblem(nextText.length);
    if (problem) {
      editorContext.showNotice?.(`The text was not changed. ${problem}`);
      return;
    }
    if (activeEditRef.current && activeEditRef.current.elementId === editingTextId) {
      activeEditRef.current.draftText = nextText;
    }
    setDraftState({ id: editingTextId, text: nextText });
  };

  const finishAndRestoreFocus = (): void => {
    const active = activeEditRef.current;
    if (active && active.elementId === editingTextId) {
      activeEditRef.current = null;
      finalizeTextEditSession(active, true, session, editorContext, interactionStore);
    }
    setDraftState(null);
    const canvasArea = textareaRef.current?.closest('[data-testid="whiteboard-canvas-area"]');
    editorContext.finishTextEdit(true);
    if (canvasArea instanceof HTMLElement) {
      canvasArea.focus({ preventScroll: true });
    }
  };

  return (
    <textarea
      ref={textareaRef}
      data-testid="whiteboard-text-editor"
      aria-label="Edit text"
      value={currentText}
      rows={1}
      wrap={box.shouldWrap ? 'soft' : 'off'}
      onChange={event => updateDraft(event.target.value)}
      onCompositionStart={() => {
        isComposingRef.current = true;
      }}
      onCompositionEnd={event => {
        isComposingRef.current = false;
        updateDraft(event.currentTarget.value);
      }}
      onPointerDown={event => event.stopPropagation()}
      onPointerMove={event => event.stopPropagation()}
      onPointerUp={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => {
        event.stopPropagation();
        const isImeComposing =
          isComposingRef.current ||
          event.nativeEvent.isComposing ||
          event.key === 'Process' ||
          event.keyCode === 229;
        if (isImeComposing) return;

        if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
          event.preventDefault();
          finishAndRestoreFocus();
          return;
        }

        if (event.key === 'Tab') {
          event.preventDefault();
        }
      }}
      onKeyUp={event => event.stopPropagation()}
      onBlur={() => {
        const active = activeEditRef.current;
        if (active && active.elementId === editingTextId && !active.finalized) {
          activeEditRef.current = null;
          finalizeTextEditSession(active, true, session, editorContext, interactionStore);
          setDraftState(null);
          editorContext.finishTextEdit(true);
        }
      }}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: `${box.width}px`,
        height: `${box.height}px`,
        transform: `translate(${screenTopLeft.x}px, ${screenTopLeft.y}px) scale(${viewport.zoom})${rotationTransform}`,
        transformOrigin: 'top left',
        fontFamily,
        fontSize: `${initialEl.fontSize}px`,
        lineHeight: String(initialEl.lineHeight),
        textAlign: initialEl.align,
        color: palette.stroke[initialEl.style.stroke],
        background: 'transparent',
        border: 'none',
        outline: 'none',
        resize: 'none',
        padding: 0,
        margin: 0,
        overflow: 'hidden',
        whiteSpace: box.shouldWrap ? 'pre-wrap' : 'pre',
        wordBreak: 'break-word',
        zIndex: 20
      }}
    />
  );
}
