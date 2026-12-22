// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type {
  ArrowElement,
  DrawElement,
  LineElement,
  TextElement
} from '@ext/whiteboard/shared/format';
import { createWhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { resetHandwrittenFontStateForTest } from '@ext/whiteboard/renderer/render/font';
import { invalidateWhiteboardPaletteCache } from '@ext/whiteboard/renderer/render/theme';
import { Whiteboard } from './Whiteboard';

function setupCanvasEnvironment() {
  const makeStub2dContext = () =>
    ({
      globalAlpha: 1,
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      strokeStyle: '',
      fillStyle: '',
      font: '',
      textBaseline: 'alphabetic',
      textAlign: 'left',
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      rect: vi.fn(),
      arc: vi.fn(),
      clip: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      setLineDash: vi.fn(),
      fillText: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 8 })
    }) as unknown as CanvasRenderingContext2D;

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => makeStub2dContext());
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
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
}

function firePointer(
  target: Element,
  type: 'pointerDown' | 'pointerMove' | 'pointerUp',
  x: number,
  y: number,
  options: Record<string, unknown> = {}
) {
  fireEvent[type](target, {
    clientX: x,
    clientY: y,
    pointerId: 1,
    button: 0,
    ...options
  });
}

afterEach(() => {
  cleanup();
  invalidateWhiteboardPaletteCache();
  resetHandwrittenFontStateForTest();
  vi.restoreAllMocks();
});

describe('<Whiteboard> phase 4-5 tools, binding, snapping, groups & Alt+drag (StrictMode)', () => {
  it('commits and cancels diamond, line, arrow, pen, and eraser with default createWhiteboardSession()', () => {
    setupCanvasEnvironment();
    const session = createWhiteboardSession();

    render(
      <StrictMode>
        <Whiteboard session={session} mode="edit" isActive measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );

    const canvasArea = screen.getByTestId('whiteboard-canvas-area');
    canvasArea.focus();

    // 1. Diamond (D): commit & cancel
    fireEvent.keyDown(canvasArea, { key: 'd' });
    expect(screen.getByTestId('wb-tool-diamond').getAttribute('aria-pressed')).toBe('true');
    firePointer(canvasArea, 'pointerDown', 50, 50);
    firePointer(canvasArea, 'pointerMove', 150, 130);
    fireEvent.keyDown(canvasArea, { key: 'Escape' });
    expect(session.getElements()).toHaveLength(0);

    fireEvent.keyDown(canvasArea, { key: 'd' });
    firePointer(canvasArea, 'pointerDown', 50, 50);
    firePointer(canvasArea, 'pointerMove', 150, 130);
    firePointer(canvasArea, 'pointerUp', 150, 130);
    expect(session.getElements()).toHaveLength(1);
    expect(session.getElements()[0]).toMatchObject({
      type: 'diamond',
      x: 50,
      y: 50,
      width: 100,
      height: 80
    });

    // 2. Line (L): commit & cancel
    fireEvent.keyDown(canvasArea, { key: 'l' });
    firePointer(canvasArea, 'pointerDown', 20, 200);
    firePointer(canvasArea, 'pointerMove', 120, 200);
    fireEvent.keyDown(canvasArea, { key: 'Escape' });
    expect(session.getElements()).toHaveLength(1);

    fireEvent.keyDown(canvasArea, { key: 'l' });
    firePointer(canvasArea, 'pointerDown', 20, 200);
    firePointer(canvasArea, 'pointerMove', 120, 204, { shiftKey: true });
    firePointer(canvasArea, 'pointerUp', 120, 204, { shiftKey: true });
    expect(session.getElements()).toHaveLength(2);
    expect(session.getElements()[1]).toMatchObject({ type: 'line', x: 20, y: 200, height: 0 });
    expect(session.getElements()[1].width).toBeCloseTo(100.08, 2);

    // 3. Pen (P): commit & cancel
    fireEvent.keyDown(canvasArea, { key: 'p' });
    firePointer(canvasArea, 'pointerDown', 10, 300);
    firePointer(canvasArea, 'pointerMove', 40, 300);
    firePointer(canvasArea, 'pointerMove', 80, 300);
    fireEvent.keyDown(canvasArea, { key: 'Escape' });
    expect(session.getElements()).toHaveLength(2);

    fireEvent.keyDown(canvasArea, { key: 'p' });
    firePointer(canvasArea, 'pointerDown', 10, 300);
    firePointer(canvasArea, 'pointerMove', 40, 300);
    firePointer(canvasArea, 'pointerMove', 80, 300);
    firePointer(canvasArea, 'pointerUp', 80, 300);
    expect(session.getElements()).toHaveLength(3);
    const drawEl = session.getElements()[2] as DrawElement;
    expect(drawEl.type).toBe('draw');
    expect(drawEl.points).toEqual([
      [0, 0],
      [70, 0]
    ]);

    // 4. Arrow (A): binds to diamond, follows moved diamond, Ctrl disables binding, cancel leaves clean
    fireEvent.keyDown(canvasArea, { key: 'a' });
    firePointer(canvasArea, 'pointerDown', 148, 90);
    firePointer(canvasArea, 'pointerMove', 300, 90);
    fireEvent.keyDown(canvasArea, { key: 'Escape' });
    expect(session.getElements()).toHaveLength(3);

    fireEvent.keyDown(canvasArea, { key: 'a' });
    firePointer(canvasArea, 'pointerDown', 148, 90);
    firePointer(canvasArea, 'pointerMove', 300, 90);
    firePointer(canvasArea, 'pointerUp', 300, 90);
    expect(session.getElements()).toHaveLength(4);
    const arrowEl = session.getElements()[3] as ArrowElement;
    expect(arrowEl.startBinding?.elementId).toBe(session.getElements()[0].id);
    const startBeforeMove = arrowEl.x + arrowEl.points[0][0];

    // Move diamond by (+40, +20) -> bound arrow follows via reconcile!
    expect(screen.getByTestId('wb-tool-select').getAttribute('aria-pressed')).toBe('true');
    firePointer(canvasArea, 'pointerDown', 100, 50);
    firePointer(canvasArea, 'pointerMove', 140, 70);
    firePointer(canvasArea, 'pointerUp', 140, 70);
    const arrowAfterMove = session.getElements()[3] as ArrowElement;
    expect(arrowAfterMove.x + arrowAfterMove.points[0][0]).toBeCloseTo(startBeforeMove + 40, 1);

    // 5. Eraser (E): cancel preserves elements, sweep commits deletion
    fireEvent.keyDown(canvasArea, { key: 'e' });
    firePointer(canvasArea, 'pointerDown', 50, 200);
    fireEvent.keyDown(canvasArea, { key: 'Escape' });
    expect(session.getElements()).toHaveLength(4);

    firePointer(canvasArea, 'pointerDown', 50, 200);
    firePointer(canvasArea, 'pointerMove', 70, 200);
    firePointer(canvasArea, 'pointerUp', 70, 200);
    expect(session.getElements()).toHaveLength(3);
  });

  it('supports Alt+drag duplicate and snapping on the Whiteboard component', () => {
    setupCanvasEnvironment();
    const session = createWhiteboardSession();

    render(
      <StrictMode>
        <Whiteboard session={session} mode="edit" isActive measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );

    const canvasArea = screen.getByTestId('whiteboard-canvas-area');
    canvasArea.focus();

    // Draw rectangle at (40, 40, 80, 60)
    fireEvent.keyDown(canvasArea, { key: 'r' });
    firePointer(canvasArea, 'pointerDown', 40, 40);
    firePointer(canvasArea, 'pointerMove', 120, 100);
    firePointer(canvasArea, 'pointerUp', 120, 100);
    expect(session.getElements()).toHaveLength(1);

    // Alt+drag duplicate from top stroke (60, 40) (clear of nw/n handles) to (62, 140)
    firePointer(canvasArea, 'pointerDown', 60, 40, { altKey: true });
    firePointer(canvasArea, 'pointerMove', 62, 140, { altKey: true });
    firePointer(canvasArea, 'pointerUp', 62, 140, { altKey: true });
    expect(session.getElements()).toHaveLength(2);
    // Snaps x=42 back to x=40 of original stationary rectangle!
    expect(session.getElements()[1]).toMatchObject({ type: 'rectangle', x: 40, y: 140 });

    // Text tool (T) button exists in registry-driven toolbar and starts pending preview on click
    fireEvent.click(screen.getByTestId('wb-tool-text'));
    expect(screen.getByTestId('wb-tool-text').getAttribute('aria-pressed')).toBe('true');
    firePointer(canvasArea, 'pointerDown', 300, 300);
    firePointer(canvasArea, 'pointerUp', 300, 300);
    // Empty text has not been committed yet
    expect(session.getElements()).toHaveLength(2);
    // Escape finishes and discards empty text
    fireEvent.keyDown(canvasArea, { key: 'Escape' });
    expect(session.getElements()).toHaveLength(2);
    // Ensure TextElement import is used cleanly
    const typed: TextElement | undefined = session.getElements().find(el => el.type === 'text') as
      TextElement | undefined;
    expect(typed).toBeUndefined();
  });

  it('draws a four-point arrow by clicking and double-clicking without triggering the double-click text editor trap', () => {
    setupCanvasEnvironment();
    const session = createWhiteboardSession();
    const r1 = session.elements.get('rectangle')!.createDefault({
      id: 'r1',
      x: 40,
      y: 80,
      width: 80,
      height: 60
    });
    const r2 = session.elements.get('rectangle')!.createDefault({
      id: 'r2',
      x: 420,
      y: 80,
      width: 80,
      height: 60
    });
    session.commit(s => ({ ...s, elements: [r1, r2] }));

    render(
      <StrictMode>
        <Whiteboard session={session} mode="edit" isActive measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );

    const canvasArea = screen.getByTestId('whiteboard-canvas-area');
    canvasArea.focus();
    fireEvent.keyDown(canvasArea, { key: 'a' });
    expect(screen.queryByTestId('wb-linear-hint')).toBeNull();

    // Click 1 (on r1) -> starts placing and shows floating hint
    firePointer(canvasArea, 'pointerDown', 118, 110);
    firePointer(canvasArea, 'pointerUp', 118, 110);
    const hint = screen.getByTestId('wb-linear-hint');
    expect(hint.textContent).toBe(
      'Click to add points · Double-click or Enter to finish · Esc to cancel'
    );
    expect(hint.className).toContain('pointer-events-none');

    // Click 2 & Click 3 (intermediate points)
    firePointer(canvasArea, 'pointerMove', 210, 40);
    firePointer(canvasArea, 'pointerDown', 210, 40);
    firePointer(canvasArea, 'pointerUp', 210, 40);

    firePointer(canvasArea, 'pointerMove', 320, 190);
    firePointer(canvasArea, 'pointerDown', 320, 190);
    firePointer(canvasArea, 'pointerUp', 320, 190);

    // Click 4 (on r2) + real browser double-click sequence: pointerdown/up, pointerdown/up, dblclick
    firePointer(canvasArea, 'pointerMove', 422, 110);
    firePointer(canvasArea, 'pointerDown', 422, 110);
    firePointer(canvasArea, 'pointerUp', 422, 110);
    firePointer(canvasArea, 'pointerDown', 422, 110);
    firePointer(canvasArea, 'pointerUp', 422, 110);
    fireEvent.doubleClick(canvasArea, { clientX: 422, clientY: 110 });

    expect(screen.queryByTestId('wb-linear-hint')).toBeNull();
    expect(screen.queryByTestId('whiteboard-text-editor')).toBeNull();
    expect(screen.getByTestId('wb-tool-select').getAttribute('aria-pressed')).toBe('true');

    const arrows = session.getElements().filter(el => el.type === 'arrow') as ArrowElement[];
    expect(arrows).toHaveLength(1);
    expect(arrows[0].points).toHaveLength(4);
    expect(arrows[0].startBinding?.elementId).toBe('r1');
    expect(arrows[0].endBinding?.elementId).toBe('r2');

    // Subsequent genuine double-click on empty canvas in Select tool still creates text
    firePointer(canvasArea, 'pointerDown', 250, 320);
    firePointer(canvasArea, 'pointerUp', 250, 320);
    firePointer(canvasArea, 'pointerDown', 250, 320);
    firePointer(canvasArea, 'pointerUp', 250, 320);
    fireEvent.doubleClick(canvasArea, { clientX: 250, clientY: 320 });
    expect(screen.getByTestId('whiteboard-text-editor')).toBeTruthy();
  });

  it('handles keyboard editing, tool switching, pan/zoom, toolbar undo/redo, read-only/session swap, and multi-board isolation while placing', () => {
    setupCanvasEnvironment();
    const sessionA = createWhiteboardSession();
    const sessionB = createWhiteboardSession();
    const rectA = sessionA.elements.get('rectangle')!.createDefault({
      id: 'rA',
      x: 30,
      y: 30,
      width: 60,
      height: 40
    });
    sessionA.commit(s => ({ ...s, elements: [rectA] }));

    const { rerender } = render(
      <StrictMode>
        <Whiteboard session={sessionA} mode="edit" isActive measureEnv={createMockMeasureEnv()} />
        <Whiteboard session={sessionB} mode="edit" isActive measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );

    const canvases = screen.getAllByTestId('whiteboard-canvas-area');
    const canvasA = canvases[0];
    canvasA.focus();

    // Start placing on board A -> hint appears only for board A; Backspace/Delete/Ctrl+Z do not delete/undo rA
    fireEvent.keyDown(canvasA, { key: 'l' });
    firePointer(canvasA, 'pointerDown', 120, 120);
    firePointer(canvasA, 'pointerUp', 120, 120);
    expect(screen.getAllByTestId('wb-linear-hint')).toHaveLength(1);

    firePointer(canvasA, 'pointerMove', 200, 120);
    firePointer(canvasA, 'pointerDown', 200, 120);
    firePointer(canvasA, 'pointerUp', 200, 120);
    fireEvent.keyDown(canvasA, { key: 'Backspace' });
    expect(screen.getByTestId('wb-linear-hint')).toBeTruthy();
    fireEvent.keyDown(canvasA, { key: 'z', ctrlKey: true });
    expect(screen.queryByTestId('wb-linear-hint')).toBeNull();
    expect(sessionA.getElements()).toHaveLength(1);

    // Pan & wheel zoom while placing keep placed points, and Enter finishes without rubber-band point
    firePointer(canvasA, 'pointerDown', 120, 120);
    firePointer(canvasA, 'pointerUp', 120, 120);
    fireEvent.keyDown(canvasA, { key: ' ', code: 'Space' });
    firePointer(canvasA, 'pointerDown', 300, 300);
    firePointer(canvasA, 'pointerMove', 340, 300);
    firePointer(canvasA, 'pointerUp', 340, 300);
    fireEvent.keyUp(canvasA, { key: ' ', code: 'Space' });
    firePointer(canvasA, 'pointerDown', 260, 120);
    firePointer(canvasA, 'pointerUp', 260, 120);
    firePointer(canvasA, 'pointerMove', 500, 400);
    fireEvent.keyDown(canvasA, { key: 'Enter' });

    const linesAfterEnter = sessionA
      .getElements()
      .filter(el => el.type === 'line') as LineElement[];
    expect(linesAfterEnter).toHaveLength(1);
    expect(linesAfterEnter[0].points).toHaveLength(2);

    // Switching tool via shortcut finishes placed points
    fireEvent.keyDown(canvasA, { key: 'l' });
    firePointer(canvasA, 'pointerDown', 100, 220);
    firePointer(canvasA, 'pointerUp', 100, 220);
    firePointer(canvasA, 'pointerDown', 200, 260);
    firePointer(canvasA, 'pointerUp', 200, 260);
    fireEvent.keyDown(canvasA, { key: 'r' });
    expect(sessionA.getElements().filter(el => el.type === 'line')).toHaveLength(2);
    expect(screen.getAllByTestId('wb-tool-rectangle')[0].getAttribute('aria-pressed')).toBe('true');

    // Toolbar Undo while placing drops the draft and keeps the committed lines
    fireEvent.keyDown(canvasA, { key: 'l' });
    firePointer(canvasA, 'pointerDown', 150, 300);
    firePointer(canvasA, 'pointerUp', 150, 300);
    firePointer(canvasA, 'pointerDown', 250, 300);
    firePointer(canvasA, 'pointerUp', 250, 300);
    expect(screen.getByTestId('wb-linear-hint')).toBeTruthy();
    fireEvent.click(screen.getAllByTestId('wb-action-undo')[0]);
    expect(screen.queryByTestId('wb-linear-hint')).toBeNull();
    expect(sessionA.getElements().filter(el => el.type === 'line')).toHaveLength(2);

    // Board becoming read-only cancels placing
    fireEvent.keyDown(canvasA, { key: 'l' });
    firePointer(canvasA, 'pointerDown', 100, 350);
    firePointer(canvasA, 'pointerUp', 100, 350);
    firePointer(canvasA, 'pointerDown', 200, 350);
    firePointer(canvasA, 'pointerUp', 200, 350);
    act(() => {
      sessionA.setReadOnly(true);
    });
    expect(screen.queryByTestId('wb-linear-hint')).toBeNull();
    expect(sessionA.getElements().filter(el => el.type === 'line')).toHaveLength(2);

    act(() => {
      sessionA.setReadOnly(false);
    });
    fireEvent.click(screen.getAllByTestId('wb-tool-line')[0]);
    firePointer(canvasA, 'pointerDown', 100, 350);
    firePointer(canvasA, 'pointerUp', 100, 350);
    firePointer(canvasA, 'pointerDown', 200, 350);
    firePointer(canvasA, 'pointerUp', 200, 350);
    const sessionC = createWhiteboardSession();
    rerender(
      <StrictMode>
        <Whiteboard session={sessionC} mode="edit" isActive measureEnv={createMockMeasureEnv()} />
        <Whiteboard session={sessionB} mode="edit" isActive measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );
    expect(screen.queryByTestId('wb-linear-hint')).toBeNull();
    expect(sessionA.getElements().filter(el => el.type === 'line')).toHaveLength(2);
    expect(sessionC.getElements()).toHaveLength(0);
  });
});
