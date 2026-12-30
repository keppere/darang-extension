// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type TextElement
} from '@ext/whiteboard/shared/format';
import { createActionRegistry } from '@ext/whiteboard/renderer/actions/registry';
import { registerBuiltInActions } from '@ext/whiteboard/renderer/actions/index';
import { createWhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import {
  arrowElement,
  rectangleElement,
  textElement
} from '@ext/whiteboard/renderer/elements/index';
import { invalidateWhiteboardPaletteCache } from '@ext/whiteboard/renderer/render/theme';
import { registerBuiltInTools } from '@ext/whiteboard/renderer/tools/index';
import { createToolRegistry } from '@ext/whiteboard/renderer/tools/registry';
import type { Gesture } from '@ext/whiteboard/renderer/tools/types';
import { createWhiteboardEditorContext } from './createEditorContext';
import { createInteractionStore } from './interactionStore';
import { dispatchWhiteboardKeyDown, dispatchWhiteboardKeyUp } from './keyboardDispatch';
import {
  handleCanvasDoubleClick,
  handleCanvasPointerDown,
  handleCanvasPointerMove,
  handleCanvasPointerUp
} from './pointerDispatch';
import { TextEditorOverlay } from './TextEditorOverlay';
import { WhiteboardNotice } from './WhiteboardNotice';

function createOverlayHarness(
  options: {
    session?: ReturnType<typeof createWhiteboardSession>;
    viewport?: { scrollX: number; scrollY: number; zoom: number };
  } = {}
) {
  const session =
    options.session ??
    createWhiteboardSession({
      viewport: options.viewport ?? { scrollX: 0, scrollY: 0, zoom: 1 }
    });
  const interactionStore = createInteractionStore();
  const tools = createToolRegistry();
  registerBuiltInTools(tools, session.elements);
  const actions = createActionRegistry();
  registerBuiltInActions(actions, session.elements);
  const measureEnv = createMockMeasureEnv();
  const editorContext = createWhiteboardEditorContext({
    session,
    interactionStore,
    tools,
    measureEnv,
    mode: 'edit',
    allowNavigation: true
  });
  return { session, interactionStore, tools, actions, editorContext };
}

function renderHarness(harness: ReturnType<typeof createOverlayHarness>) {
  const activeGestureRef: {
    current: {
      pointerId: number;
      gesture: Gesture;
      isPan: boolean;
      lastScreenPoint: { x: number; y: number };
    } | null;
  } = {
    current: null
  };
  let canvasEl: HTMLDivElement | null = null;
  const focusCanvas = () => canvasEl?.focus({ preventScroll: true });
  const cancelActiveGesture = () => {
    activeGestureRef.current?.gesture.cancel();
    activeGestureRef.current = null;
  };

  const pointerDeps = {
    isActive: true,
    effectiveMode: 'edit' as const,
    allowNavigation: true,
    session: harness.session,
    interactionStore: harness.interactionStore,
    editorContext: harness.editorContext,
    tools: harness.tools,
    activeGestureRef,
    focusCanvas,
    cancelActiveGesture
  };

  const keyboardDeps = {
    isActive: true,
    effectiveMode: 'edit' as const,
    allowNavigation: true,
    getCanvasArea: () => canvasEl,
    interactionStore: harness.interactionStore,
    editorContext: harness.editorContext,
    tools: harness.tools,
    actions: harness.actions,
    getActiveGesture: () => activeGestureRef.current,
    cancelActiveGesture
  };

  const rendered = render(
    <StrictMode>
      <div
        ref={el => {
          canvasEl = el;
        }}
        tabIndex={0}
        data-testid="whiteboard-canvas-area"
        onKeyDown={e => dispatchWhiteboardKeyDown(e, keyboardDeps)}
        onKeyUp={e => dispatchWhiteboardKeyUp(e, keyboardDeps)}
        onPointerDown={e => handleCanvasPointerDown(e, pointerDeps)}
        onPointerMove={e => handleCanvasPointerMove(e, pointerDeps)}
        onPointerUp={e => handleCanvasPointerUp(e, pointerDeps)}
        onDoubleClick={e => handleCanvasDoubleClick(e, pointerDeps)}
      >
        <TextEditorOverlay
          session={harness.session}
          editorContext={harness.editorContext}
          interactionStore={harness.interactionStore}
        />
      </div>
    </StrictMode>
  );

  return {
    ...rendered,
    canvasArea: screen.getByTestId('whiteboard-canvas-area')
  };
}

afterEach(() => {
  cleanup();
  invalidateWhiteboardPaletteCache();
  vi.restoreAllMocks();
});

describe('<TextEditorOverlay> (StrictMode)', () => {
  it('places textarea with canvas transform, edits on Enter, inserts newline on Enter, finishes on Escape & Ctrl/Cmd+Enter, and discards empty text', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      toJSON: () => ({})
    }));

    const harness = createOverlayHarness({
      viewport: { scrollX: 25, scrollY: 15, zoom: 2 }
    });
    const { canvasArea } = renderHarness(harness);

    // 1. Double-click empty canvas creates new text positioned with canvas transform
    fireEvent.doubleClick(canvasArea, { clientX: 150, clientY: 130, button: 0 });
    // scene point = (150/2 - 25, 130/2 - 15) = (50, 50)
    const textarea = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;
    expect(textarea.style.transform).toContain('translate(150px, 130px) scale(2)');

    // Plain Enter inside textarea inserts newline (handled by textarea, not finishing)
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(screen.getByTestId('whiteboard-text-editor')).toBeTruthy();

    fireEvent.change(textarea, { target: { value: 'Line 1\nLine 2' } });
    // Ctrl+Enter finishes and commits ONE history entry
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(screen.queryByTestId('whiteboard-text-editor')).toBeNull();
    expect(harness.session.getElements()).toHaveLength(1);
    expect(harness.session.getDirtyRevision()).toBe(1);
    const created = harness.session.getElements()[0] as TextElement;
    expect(created).toMatchObject({ type: 'text', text: 'Line 1\nLine 2', x: 50, y: 50 });

    // 2. Press Enter on selected element to edit existing text; Escape finishes with one history entry
    canvasArea.focus();
    fireEvent.keyDown(canvasArea, { key: 'Enter' });
    const editBox = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;
    expect(editBox.value).toBe('Line 1\nLine 2');
    fireEvent.change(editBox, { target: { value: 'Updated' } });
    fireEvent.keyDown(editBox, { key: 'Escape' });
    expect(screen.queryByTestId('whiteboard-text-editor')).toBeNull();
    expect(harness.session.getDirtyRevision()).toBe(2);
    expect((harness.session.getElements()[0] as TextElement).text).toBe('Updated');

    // 3. Clearing text to empty discards/deletes the element; empty new text adds zero history entries
    fireEvent.keyDown(canvasArea, { key: 'Enter' });
    const clearBox = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;
    fireEvent.change(clearBox, { target: { value: '   ' } });
    fireEvent.keyDown(clearBox, { key: 'Escape' });
    expect(harness.session.getElements()).toHaveLength(0);
    expect(harness.session.getDirtyRevision()).toBe(3);

    fireEvent.doubleClick(canvasArea, { clientX: 200, clientY: 200, button: 0 });
    const emptyBox = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;
    fireEvent.keyDown(emptyBox, { key: 'Escape' });
    expect(harness.session.getElements()).toHaveLength(0);
    expect(harness.session.getDirtyRevision()).toBe(3);
  });

  it('refuses a text over the limit with a notice, and keeps what was there', () => {
    const harness = createOverlayHarness({});
    const { canvasArea } = renderHarness(harness);
    render(
      <WhiteboardNotice session={harness.session} interactionStore={harness.interactionStore} />
    );
    fireEvent.doubleClick(canvasArea, { clientX: 150, clientY: 130, button: 0 });
    const textarea = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'before' } });
    fireEvent.change(textarea, { target: { value: 'x'.repeat(100_001) } });
    expect(textarea.value).toBe('before');
    expect(screen.getByRole('alert').textContent).toContain('100,001 characters');
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(harness.session.getElements()).toMatchObject([{ text: 'before' }]);
    expect(screen.queryByRole('alert')).toBeNull();

    const [element] = harness.session.getElements();
    const elements = Array.from({ length: 10_001 }, (_, i) => ({ ...element, id: `t${i}` }));
    act(() => void harness.session.commit(scene => ({ ...scene, elements })));
    expect(screen.getByRole('alert').textContent).toContain('10,001 elements');
  });

  it('respects IME composition (Enter/Escape during composition do not end editing)', () => {
    const harness = createOverlayHarness();
    const { canvasArea } = renderHarness(harness);

    fireEvent.doubleClick(canvasArea, { clientX: 100, clientY: 100, button: 0 });
    const textarea = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;

    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(screen.getByTestId('whiteboard-text-editor')).toBeTruthy();

    fireEvent.compositionEnd(textarea, { currentTarget: { value: '日本語' } });
    fireEvent.change(textarea, { target: { value: '日本語' } });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    expect(screen.queryByTestId('whiteboard-text-editor')).toBeNull();
    expect((harness.session.getElements()[0] as TextElement).text).toBe('日本語');
  });

  it('double-clicks shape and arrow to edit bound labels, and commits synchronously on ctx.finishTextEdit and unmount', () => {
    const rect = rectangleElement.createDefault({
      id: 'r1',
      x: 50,
      y: 50,
      width: 120,
      height: 60,
      style: { fill: 'blue' }
    });
    const arrow: ArrowElement = arrowElement.createDefault({
      id: 'a1',
      x: 50,
      y: 220,
      points: [
        [0, 0],
        [200, 0]
      ]
    });
    const session = createWhiteboardSession({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [rect, arrow]
      }
    });

    const harness = createOverlayHarness({ session });
    const { canvasArea, unmount } = renderHarness(harness);

    // Double-click shape adds centred label; Ctrl+S / ctx.finishTextEdit(true) commits synchronously
    fireEvent.doubleClick(canvasArea, { clientX: 100, clientY: 80, button: 0 });
    const shapeLabelBox = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;
    fireEvent.change(shapeLabelBox, { target: { value: 'Node A' } });
    harness.editorContext.finishTextEdit(true);

    expect(harness.interactionStore.getState().editingTextId).toBeUndefined();
    const shapeLabel = session
      .getElements()
      .find(el => el.type === 'text' && 'containerId' in el && el.containerId === 'r1') as
      TextElement | undefined;
    expect(shapeLabel?.text).toBe('Node A');

    // Double-click arrow edits its label and commits on unmount
    fireEvent.doubleClick(canvasArea, { clientX: 150, clientY: 220, button: 0 });
    const arrowLabelBox = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;
    fireEvent.change(arrowLabelBox, { target: { value: 'links to' } });
    unmount();

    const arrowLabel = session
      .getElements()
      .find(el => el.type === 'text' && 'containerId' in el && el.containerId === 'a1') as
      TextElement | undefined;
    expect(arrowLabel?.text).toBe('links to');
  });

  it('commits active text when whiteboard:commit-text-edit fires on textarea even if focus is elsewhere', () => {
    const harness = createOverlayHarness();
    const { canvasArea } = renderHarness(harness);

    fireEvent.doubleClick(canvasArea, { clientX: 80, clientY: 90, button: 0 });
    const textarea = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Menu Save Draft' } });

    act(() => {
      Object.defineProperty(document, 'activeElement', {
        configurable: true,
        get: () => document.body
      });
      textarea.dispatchEvent(new CustomEvent('whiteboard:commit-text-edit'));
    });

    expect(screen.queryByTestId('whiteboard-text-editor')).toBeNull();
    expect(harness.session.getElements()).toHaveLength(1);
    expect((harness.session.getElements()[0] as TextElement).text).toBe('Menu Save Draft');
  });

  it('positions rotated standalone text and double-clicked rotated shape labels using rotated world top-left', () => {
    // 'Rotated' measures 7 * 20 * 0.6 = 84px wide, 20 * 1.25 = 25px tall under createMockMeasureEnv()
    const rotText: TextElement = {
      ...textElement.createDefault({
        id: 't-rot',
        x: 100,
        y: 100,
        width: 84,
        height: 25,
        text: 'Rotated'
      }),
      angle: Math.PI / 2
    };
    const rotRect = {
      ...rectangleElement.createDefault({
        id: 'r-rot',
        x: 300,
        y: 100,
        width: 100,
        height: 40,
        style: { fill: 'blue' }
      }),
      angle: Math.PI / 2
    };
    const session = createWhiteboardSession({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [rotText, rotRect]
      }
    });

    const harness = createOverlayHarness({ session });
    const { canvasArea } = renderHarness(harness);

    // Double-click rotated standalone text at its center (142, 112.5)
    // Box (100, 100, 84, 25) rotated +90deg around (142, 112.5) puts world top-left at (154.5, 70.5)
    fireEvent.doubleClick(canvasArea, { clientX: 142, clientY: 112.5, button: 0 });
    const textEditor = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;
    expect(textEditor.style.transform).toContain('translate(154.5px, 70.5px)');
    expect(textEditor.style.transform).toContain(`rotate(${Math.PI / 2}rad)`);
    fireEvent.keyDown(textEditor, { key: 'Escape' });

    // Double-click rotated shape at its center (350, 120) -> creates & commits rotated label
    fireEvent.doubleClick(canvasArea, { clientX: 350, clientY: 120, button: 0 });
    const shapeEditor = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;
    expect(shapeEditor.style.transform).toContain(`rotate(${Math.PI / 2}rad)`);
    fireEvent.change(shapeEditor, { target: { value: 'Rotated Label' } });
    fireEvent.keyDown(shapeEditor, { key: 'Escape' });

    const label = session
      .getElements()
      .find(el => el.type === 'text' && 'containerId' in el && el.containerId === 'r-rot') as
      TextElement | undefined;
    expect(label?.text).toBe('Rotated Label');
    expect(label?.angle).toBeCloseTo(Math.PI / 2, 6);
  });
});
