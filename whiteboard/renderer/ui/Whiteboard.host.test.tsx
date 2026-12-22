// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  DEFAULT_ELEMENT_STYLE,
  type EllipseElement,
  type RectangleElement
} from '@ext/whiteboard/shared/format';
import { parseEllipseElement, parseRectangleElement } from '@ext/whiteboard/shared/parse';
import { boundsContainsPoint } from '@ext/whiteboard/renderer/core/geometry';
import { createWhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { resetHandwrittenFontStateForTest } from '@ext/whiteboard/renderer/render/font';
import { invalidateWhiteboardPaletteCache } from '@ext/whiteboard/renderer/render/theme';
import { createActionRegistry } from '@ext/whiteboard/renderer/actions/registry';
import { registerBuiltInActions } from '@ext/whiteboard/renderer/actions/index';
import { createToolRegistry } from '@ext/whiteboard/renderer/tools/registry';
import { registerBuiltInTools } from '@ext/whiteboard/renderer/tools/index';
import { Whiteboard } from './Whiteboard';

const fakeRectDef: ElementDefinition<RectangleElement> = {
  type: 'rectangle',
  capabilities: {
    styles: ['stroke', 'fill'],
    bindable: true,
    labelable: true,
    handles: 'box'
  },
  createDefault: input => ({
    id: input.id,
    type: 'rectangle',
    x: input.x,
    y: input.y,
    width: input.width ?? 100,
    height: input.height ?? 60,
    angle: 0,
    seed: input.seed ?? 1,
    groupIds: [],
    style: { ...DEFAULT_ELEMENT_STYLE, ...input.style }
  }),
  parse: parseRectangleElement,
  bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
  hitTest: (el, pt, tol) =>
    boundsContainsPoint({ x: el.x, y: el.y, width: el.width, height: el.height }, pt, tol),
  resize: (el, change) =>
    change.kind === 'box'
      ? {
          ...el,
          x: change.bounds.x,
          y: change.bounds.y,
          width: change.bounds.width,
          height: change.bounds.height
        }
      : el,
  draw: el => [
    {
      kind: 'path',
      commands: [
        { cmd: 'M', x: 0, y: 0 },
        { cmd: 'L', x: el.width, y: 0 },
        { cmd: 'L', x: el.width, y: el.height },
        { cmd: 'L', x: 0, y: el.height },
        { cmd: 'Z' }
      ],
      stroke: el.style.stroke,
      fill: el.style.fill,
      strokeWidth: el.style.strokeWidth,
      strokeStyle: el.style.strokeStyle
    }
  ]
};

const fakeEllipseDef: ElementDefinition<EllipseElement> = {
  type: 'ellipse',
  capabilities: {
    styles: ['stroke', 'fill'],
    bindable: true,
    labelable: true,
    handles: 'box'
  },
  createDefault: input => ({
    ...fakeRectDef.createDefault(input),
    type: 'ellipse'
  }),
  parse: parseEllipseElement,
  bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
  hitTest: (el, pt, tol) =>
    boundsContainsPoint({ x: el.x, y: el.y, width: el.width, height: el.height }, pt, tol),
  resize: (el, change) =>
    change.kind === 'box'
      ? {
          ...el,
          x: change.bounds.x,
          y: change.bounds.y,
          width: change.bounds.width,
          height: change.bounds.height
        }
      : el,
  draw: el =>
    fakeRectDef.draw(
      { ...el, type: 'rectangle' },
      { measureText: createMockMeasureEnv().measureText }
    )
};

function setupCanvasEnvironment() {
  const strokeCalls = vi.fn();
  const clearCalls = vi.fn();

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
      clearRect: clearCalls,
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
      stroke: strokeCalls,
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

  return { strokeCalls, clearCalls };
}

function makeFakeSession() {
  const elements = createElementRegistry();
  elements.register(fakeRectDef);
  elements.register(fakeEllipseDef);
  const tools = createToolRegistry();
  registerBuiltInTools(tools, elements);
  const actions = createActionRegistry();
  registerBuiltInActions(actions, elements);
  const session = createWhiteboardSession({ elements });
  return { session, elements, tools, actions };
}

function firePointer(
  target: Element,
  type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel',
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
  document.documentElement.removeAttribute('data-theme');
  vi.restoreAllMocks();
});

describe('<Whiteboard> component (StrictMode)', () => {
  it('draws, selects, moves, resizes and undoes with pointer events under StrictMode', () => {
    const { strokeCalls } = setupCanvasEnvironment();
    const { session, tools, actions } = makeFakeSession();

    render(
      <StrictMode>
        <Whiteboard
          session={session}
          mode="edit"
          allowNavigation
          isActive
          tools={tools}
          actions={actions}
          measureEnv={createMockMeasureEnv()}
        />
      </StrictMode>
    );

    const canvasArea = screen.getByTestId('whiteboard-canvas-area');
    expect(screen.getByTestId('whiteboard-empty-hint')).toBeTruthy();

    // 1. Pick Rectangle tool and draw a 100x60 box at (50, 50)
    fireEvent.click(screen.getByTestId('wb-tool-rectangle'));
    expect(screen.getByTestId('wb-tool-rectangle').getAttribute('aria-pressed')).toBe('true');

    firePointer(canvasArea, 'pointerDown', 50, 50);
    firePointer(canvasArea, 'pointerMove', 150, 110);
    firePointer(canvasArea, 'pointerUp', 150, 110);

    expect(session.getElements()).toHaveLength(1);
    expect(session.getElements()[0]).toMatchObject({
      type: 'rectangle',
      x: 50,
      y: 50,
      width: 100,
      height: 60
    });
    expect(screen.queryByTestId('whiteboard-empty-hint')).toBeNull();
    // Automatically returns to Select unless tool-locked
    expect(screen.getByTestId('wb-tool-select').getAttribute('aria-pressed')).toBe('true');
    expect(strokeCalls).toHaveBeenCalled();

    // 2. Move rectangle by (+40, +20) -> (90, 70)
    firePointer(canvasArea, 'pointerDown', 100, 80);
    firePointer(canvasArea, 'pointerMove', 140, 100);
    firePointer(canvasArea, 'pointerUp', 140, 100);
    expect(session.getElements()[0]).toMatchObject({ x: 90, y: 70, width: 100, height: 60 });

    // 3. Resize via SE handle (at 190, 130) to (230, 160) -> width 140, height 90
    firePointer(canvasArea, 'pointerDown', 190, 130);
    firePointer(canvasArea, 'pointerMove', 230, 160);
    firePointer(canvasArea, 'pointerUp', 230, 160);
    expect(session.getElements()[0]).toMatchObject({ x: 90, y: 70, width: 140, height: 90 });

    // 4. Undo resize, move and create; then redo create
    fireEvent.click(screen.getByTestId('wb-action-undo'));
    expect(session.getElements()[0]).toMatchObject({ x: 90, y: 70, width: 100, height: 60 });

    fireEvent.click(screen.getByTestId('wb-action-undo'));
    expect(session.getElements()[0]).toMatchObject({ x: 50, y: 50, width: 100, height: 60 });

    fireEvent.keyDown(canvasArea, { key: 'z', ctrlKey: true });
    expect(session.getElements()).toHaveLength(0);

    fireEvent.keyDown(canvasArea, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(session.getElements()).toHaveLength(1);

    // 5. Escape / pointercancel cancels in-progress gesture without committing
    fireEvent.keyDown(canvasArea, { key: 'o' });
    expect(screen.getByTestId('wb-tool-ellipse').getAttribute('aria-pressed')).toBe('true');
    firePointer(canvasArea, 'pointerDown', 300, 300);
    firePointer(canvasArea, 'pointerMove', 360, 360);
    fireEvent.keyDown(canvasArea, { key: 'Escape' });
    firePointer(canvasArea, 'pointerUp', 360, 360);
    expect(session.getElements()).toHaveLength(1);

    fireEvent.keyDown(canvasArea, { key: 'o' });
    firePointer(canvasArea, 'pointerDown', 300, 300);
    firePointer(canvasArea, 'pointerMove', 360, 360);
    firePointer(canvasArea, 'pointerCancel', 360, 360);
    expect(session.getElements()).toHaveLength(1);

    // 6. Space+drag and middle-drag pan the viewport
    fireEvent.keyDown(canvasArea, { key: ' ', code: 'Space' });
    firePointer(canvasArea, 'pointerDown', 100, 100);
    firePointer(canvasArea, 'pointerMove', 140, 130);
    firePointer(canvasArea, 'pointerUp', 140, 130);
    fireEvent.keyUp(canvasArea, { key: ' ', code: 'Space' });
    expect(session.getViewport()).toEqual({ scrollX: 40, scrollY: 30, zoom: 1 });

    firePointer(canvasArea, 'pointerDown', 140, 130, { button: 1 });
    firePointer(canvasArea, 'pointerMove', 120, 110, { button: 1 });
    firePointer(canvasArea, 'pointerUp', 120, 110, { button: 1 });
    expect(session.getViewport()).toEqual({ scrollX: 20, scrollY: 10, zoom: 1 });
  });

  it('keeps two mounted boards completely isolated and triggers shortcuts only when focused and not typing', () => {
    setupCanvasEnvironment();
    const boardA = makeFakeSession();
    const boardB = makeFakeSession();

    render(
      <StrictMode>
        <div>
          <input data-testid="external-input" />
          <Whiteboard
            session={boardA.session}
            tools={boardA.tools}
            actions={boardA.actions}
            measureEnv={createMockMeasureEnv()}
          />
          <Whiteboard
            session={boardB.session}
            tools={boardB.tools}
            actions={boardB.actions}
            measureEnv={createMockMeasureEnv()}
          />
        </div>
      </StrictMode>
    );

    const boards = screen.getAllByTestId('whiteboard-canvas-area');
    const rectButtons = screen.getAllByTestId('wb-tool-rectangle');
    const selectButtons = screen.getAllByTestId('wb-tool-select');

    // Switching tool on board A does not affect board B
    fireEvent.click(rectButtons[0]);
    expect(rectButtons[0].getAttribute('aria-pressed')).toBe('true');
    expect(selectButtons[1].getAttribute('aria-pressed')).toBe('true');

    // Drawing on board A does not affect board B
    firePointer(boards[0], 'pointerDown', 10, 10);
    firePointer(boards[0], 'pointerMove', 90, 60);
    firePointer(boards[0], 'pointerUp', 90, 60);
    expect(boardA.session.getElements()).toHaveLength(1);
    expect(boardB.session.getElements()).toHaveLength(0);

    // Typing inside an external input does not trigger board shortcuts
    const externalInput = screen.getByTestId('external-input');
    externalInput.focus();
    fireEvent.keyDown(externalInput, { key: 'r' });
    expect(rectButtons[1].getAttribute('aria-pressed')).toBe('false');

    // Tool lock Q on board A keeps rectangle tool active on A only
    boards[0].focus();
    fireEvent.keyDown(boards[0], { key: 'q' });
    expect(screen.getAllByTestId('wb-action-tool-lock')[0].getAttribute('aria-pressed')).toBe(
      'true'
    );
    expect(screen.getAllByTestId('wb-action-tool-lock')[1].getAttribute('aria-pressed')).toBe(
      'false'
    );
  });

  it('blocks edits in view mode, allows navigation when enabled, and repaints on theme/font changes', async () => {
    let fontLoadedListener: ((event: Event) => void) | undefined;
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        load: vi.fn().mockResolvedValue([]),
        addEventListener: (_type: string, cb: (event: Event) => void) => {
          fontLoadedListener = cb;
        },
        removeEventListener: vi.fn()
      }
    });

    const { clearCalls } = setupCanvasEnvironment();
    const { session, tools, actions } = makeFakeSession();
    session.commit(s => ({
      ...s,
      elements: [fakeRectDef.createDefault({ id: 'r1', x: 20, y: 20, width: 80, height: 50 })]
    }));

    const { rerender } = render(
      <StrictMode>
        <Whiteboard
          session={session}
          mode="view"
          allowNavigation
          isActive
          tools={tools}
          actions={actions}
          measureEnv={createMockMeasureEnv()}
        />
      </StrictMode>
    );

    const canvasArea = screen.getByTestId('whiteboard-canvas-area');
    expect((screen.getByTestId('wb-tool-rectangle') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('wb-tool-hand') as HTMLButtonElement).disabled).toBe(false);
    // Entering view mode switches non-view tools (like default 'select') to view-allowed 'hand'
    expect(screen.getByTestId('wb-tool-hand').getAttribute('aria-pressed')).toBe('true');

    // Edit shortcuts and pointer drags do not mutate scene in view mode; hand allows navigation pan
    canvasArea.focus();
    fireEvent.keyDown(canvasArea, { key: 'r' });
    firePointer(canvasArea, 'pointerDown', 30, 30);
    firePointer(canvasArea, 'pointerMove', 90, 90);
    firePointer(canvasArea, 'pointerUp', 90, 90);
    expect(session.getElements()[0]).toMatchObject({ x: 20, y: 20 });
    expect(session.getDirtyRevision()).toBe(1);
    const scrollYAfterHandPan = session.getViewport().scrollY;
    expect(scrollYAfterHandPan).toBe(60);

    // Double-click in view mode does not mutate or start text edit
    fireEvent.doubleClick(canvasArea);
    expect(screen.queryByTestId('whiteboard-text-editor')).toBeNull();

    // Wheel pan/zoom works when allowNavigation=true and calls preventDefault
    const wheelNav = new WheelEvent('wheel', {
      deltaY: 40,
      cancelable: true,
      bubbles: true
    });
    canvasArea.dispatchEvent(wheelNav);
    expect(wheelNav.defaultPrevented).toBe(true);
    expect(session.getViewport().scrollY).toBe(scrollYAfterHandPan - 40);

    // Theme change triggers repaint
    const clearsBeforeTheme = clearCalls.mock.calls.length;
    document.documentElement.setAttribute('data-theme', 'light');
    await waitFor(() => {
      expect(clearCalls.mock.calls.length).toBeGreaterThan(clearsBeforeTheme);
    });

    // Font load triggers repaint
    const clearsBeforeFont = clearCalls.mock.calls.length;
    fontLoadedListener?.({ fontfaces: [{ family: 'Excalifont' }] } as unknown as Event);
    expect(clearCalls.mock.calls.length).toBeGreaterThan(clearsBeforeFont);

    // Disabling allowNavigation lets wheel bubble untouched for host scrolling
    rerender(
      <StrictMode>
        <Whiteboard
          session={session}
          mode="view"
          allowNavigation={false}
          isActive
          tools={tools}
          actions={actions}
          measureEnv={createMockMeasureEnv()}
        />
      </StrictMode>
    );
    const wheelLocked = new WheelEvent('wheel', {
      deltaY: 40,
      cancelable: true,
      bubbles: true
    });
    canvasArea.dispatchEvent(wheelLocked);
    expect(wheelLocked.defaultPrevented).toBe(false);
    expect(session.getViewport().scrollY).toBe(scrollYAfterHandPan - 40);
  });

  it('draws end-to-end with default createWhiteboardSession elements/reconciler, swaps sessions cleanly, and blocks mid-gesture shortcuts', () => {
    setupCanvasEnvironment();
    const sessionA = createWhiteboardSession();
    const sessionB = createWhiteboardSession({ readOnly: true });

    const { rerender } = render(
      <StrictMode>
        <Whiteboard session={sessionA} mode="edit" isActive measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );

    const canvasArea = screen.getByTestId('whiteboard-canvas-area');
    expect(screen.getByTestId('whiteboard-empty-hint')).toBeTruthy();

    // Draw a real rectangle using default built-in tools, elements and reconciler
    fireEvent.click(screen.getByTestId('wb-tool-rectangle'));
    firePointer(canvasArea, 'pointerDown', 40, 50);
    firePointer(canvasArea, 'pointerMove', 160, 130);

    // Mid-gesture tool/action shortcuts (v, Delete) must not abort or mutate while dragging
    fireEvent.keyDown(canvasArea, { key: 'v' });
    fireEvent.keyDown(canvasArea, { key: 'Delete' });
    expect(screen.getByTestId('wb-tool-rectangle').getAttribute('aria-pressed')).toBe('true');

    firePointer(canvasArea, 'pointerUp', 160, 130);
    expect(sessionA.getElements()).toHaveLength(1);
    expect(sessionA.getElements()[0]).toMatchObject({
      type: 'rectangle',
      x: 40,
      y: 50,
      width: 120,
      height: 80
    });

    // Space+drag pan cancellation via Escape resets cursor from 'grabbing'
    fireEvent.keyDown(canvasArea, { key: ' ', code: 'Space' });
    firePointer(canvasArea, 'pointerDown', 80, 80);
    expect((canvasArea as HTMLElement).style.cursor).toBe('grabbing');
    fireEvent.keyDown(canvasArea, { key: 'Escape' });
    expect((canvasArea as HTMLElement).style.cursor).toBe('grab');
    fireEvent.keyUp(canvasArea, { key: ' ', code: 'Space' });
    expect((canvasArea as HTMLElement).style.cursor).toBe('default');

    // Swapping session prop updates mode/empty-hint without leaking selection or crashing
    rerender(
      <StrictMode>
        <Whiteboard session={sessionB} mode="edit" isActive measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );
    expect(screen.getByTestId('wb-tool-rectangle').getAttribute('disabled')).not.toBeNull();
    expect(screen.queryByTestId('whiteboard-empty-hint')).toBeNull();
  });
});
