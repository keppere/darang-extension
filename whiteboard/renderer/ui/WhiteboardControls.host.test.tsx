// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ArrowElement, TextElement } from '@ext/whiteboard/shared/format';
import { serializeClipboardSelection } from '@ext/whiteboard/renderer/core/clipboardData';
import { createWhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { resetHandwrittenFontStateForTest } from '@ext/whiteboard/renderer/render/font';
import { invalidateWhiteboardPaletteCache } from '@ext/whiteboard/renderer/render/theme';
import { createToolRegistry } from '@ext/whiteboard/renderer/tools/registry';
import { registerBuiltInTools } from '@ext/whiteboard/renderer/tools/index';
import type { ToolDefinition } from '@ext/whiteboard/renderer/tools/types';
import { STYLE_DEFAULTS_STORAGE_KEY } from './styleDefaults';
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

afterEach(() => {
  cleanup();
  localStorage.removeItem(STYLE_DEFAULTS_STORAGE_KEY);
  invalidateWhiteboardPaletteCache();
  resetHandwrittenFontStateForTest();
  vi.restoreAllMocks();
});

describe('<Whiteboard> controls, style panel, clipboard, menus, and zoom', () => {
  it('renders registry tools (including custom tools) with icons/aria-labels, capability-driven style panel, and remembers defaults', () => {
    setupCanvasEnvironment();
    const session = createWhiteboardSession();
    const customTool: ToolDefinition = {
      id: 'custom-star',
      label: 'Custom Star',
      shortcuts: ['s'],
      getCursor: () => 'crosshair',
      onPointerDown: () => null
    };
    const tools = createToolRegistry();
    registerBuiltInTools(tools, session.elements);
    tools.register(customTool);

    const rect = session.elements.get('rectangle')!.createDefault({
      id: 'r1',
      x: 50,
      y: 50,
      width: 100,
      height: 60
    });
    const arrow = session.elements.get('arrow')!.createDefault({
      id: 'a1',
      x: 200,
      y: 50,
      width: 100,
      height: 0
    });
    session.commit(s => ({ ...s, elements: [rect, arrow] }));

    const { unmount } = render(
      <StrictMode>
        <Whiteboard session={session} tools={tools} measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );

    // Custom tool from registry appears in toolbar
    expect(screen.getByTestId('wb-tool-custom-star').getAttribute('aria-label')).toBe(
      'Custom Star'
    );
    // Style panel hidden when select tool active and nothing selected
    expect(screen.queryByTestId('whiteboard-style-panel')).toBeNull();

    // Selecting rectangle tool shows rectangle capabilities (corners, fill, roughness) without arrowheads/font
    fireEvent.click(screen.getByTestId('wb-tool-rectangle'));
    expect(screen.getByTestId('whiteboard-style-panel')).toBeTruthy();
    expect(screen.getByTestId('wb-style-corners')).toBeTruthy();
    expect(screen.getByTestId('wb-style-roughness')).toBeTruthy();
    expect(screen.queryByTestId('wb-style-endHead')).toBeNull();
    expect(screen.queryByTestId('wb-style-font')).toBeNull();

    // Select r1 via canvas pointerDown on its stroke (transparent fill hits stroke only) and change style
    fireEvent.click(screen.getByTestId('wb-tool-select'));
    const canvasArea = screen.getByTestId('whiteboard-canvas-area');
    fireEvent.pointerDown(canvasArea, { clientX: 50, clientY: 50, pointerId: 1, button: 0 });
    fireEvent.pointerUp(canvasArea, { clientX: 50, clientY: 50, pointerId: 1, button: 0 });

    const revBefore = session.getDirtyRevision();
    fireEvent.click(screen.getByTestId('wb-style-stroke-blue'));
    fireEvent.click(screen.getByRole('radio', { name: 'Cartoon (roughness 2)' }));
    expect(session.getElement('r1')?.style).toMatchObject({ stroke: 'blue', roughness: 2 });
    expect(session.getDirtyRevision()).toBe(revBefore + 2);

    // Remounting a second board remembers stroke='blue' and roughness=2 from localStorage
    unmount();
    const session2 = createWhiteboardSession();
    render(
      <StrictMode>
        <Whiteboard session={session2} measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );
    fireEvent.click(screen.getByTestId('wb-tool-rectangle'));
    expect(screen.getByTestId('wb-style-stroke-blue').getAttribute('aria-pressed')).toBe('true');
    expect(
      screen.getByRole('radio', { name: 'Cartoon (roughness 2)' }).getAttribute('aria-checked')
    ).toBe('true');
  });

  it('handles DOM copy, cut, paste (Darang marker and plain text), duplicate, group/ungroup, and layer order', () => {
    setupCanvasEnvironment();
    const session = createWhiteboardSession();
    const r1 = session.elements.get('rectangle')!.createDefault({
      id: 'r1',
      x: 40,
      y: 40,
      width: 80,
      height: 50
    });
    const r2 = session.elements.get('rectangle')!.createDefault({
      id: 'r2',
      x: 200,
      y: 40,
      width: 80,
      height: 50
    });
    session.commit(s => ({ ...s, elements: [r1, r2] }));

    render(
      <StrictMode>
        <div>
          <input data-testid="outside-input" />
          <Whiteboard session={session} measureEnv={createMockMeasureEnv()} />
        </div>
      </StrictMode>
    );

    const canvasArea = screen.getByTestId('whiteboard-canvas-area');
    canvasArea.focus();

    // Select all (Ctrl+A) and Group (Ctrl+G)
    fireEvent.keyDown(canvasArea, { key: 'a', ctrlKey: true });
    fireEvent.keyDown(canvasArea, { key: 'g', ctrlKey: true });
    expect(session.getElement('r1')!.groupIds).toHaveLength(1);
    expect(session.getElement('r1')!.groupIds).toEqual(session.getElement('r2')!.groupIds);

    // Ungroup (Ctrl+Shift+G)
    fireEvent.keyDown(canvasArea, { key: 'g', ctrlKey: true, shiftKey: true });
    expect(session.getElement('r1')!.groupIds).toEqual([]);

    // Layer order: select r1 on its stroke (40, 40) and bring to front (Ctrl+Shift+])
    fireEvent.pointerDown(canvasArea, { clientX: 40, clientY: 40, pointerId: 1, button: 0 });
    fireEvent.pointerUp(canvasArea, { clientX: 40, clientY: 40, pointerId: 1, button: 0 });
    fireEvent.keyDown(canvasArea, {
      key: '}',
      code: 'BracketRight',
      ctrlKey: true,
      shiftKey: true
    });
    expect(session.getElements().map(e => e.id)).toEqual(['r2', 'r1']);

    // Duplicate (Ctrl+D)
    fireEvent.keyDown(canvasArea, { key: 'd', ctrlKey: true });
    expect(session.getElements()).toHaveLength(3);

    // DOM Copy & Cut & Paste with Darang JSON marker
    const setData = vi.fn();
    fireEvent.copy(canvasArea, { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledTimes(1);
    const copiedText = setData.mock.calls[0][1] as string;
    expect(copiedText).toContain('darang-whiteboard/clipboard');

    const cutSetData = vi.fn();
    fireEvent.cut(canvasArea, { clipboardData: { setData: cutSetData } });
    expect(cutSetData).toHaveBeenCalledTimes(1);
    expect(session.getElements()).toHaveLength(2);

    const marker = serializeClipboardSelection([r1], ['r1']);
    fireEvent.paste(canvasArea, { clipboardData: { getData: () => marker } });
    expect(session.getElements()).toHaveLength(3);

    // Plain text paste -> text element
    fireEvent.paste(canvasArea, { clipboardData: { getData: () => 'Pasted Note' } });
    expect(session.getElements()).toHaveLength(4);
    expect(session.getElements()[3]).toMatchObject({ type: 'text', text: 'Pasted Note' });

    // Paste ignored when focus is in an external input
    const outsideInput = screen.getByTestId('outside-input');
    outsideInput.focus();
    fireEvent.paste(canvasArea, { clipboardData: { getData: () => 'Should Not Paste' } });
    expect(session.getElements()).toHaveLength(4);
  });

  it('provides right-click context menu, bottom-left zoom control, Back to content, view-mode navigation-only, and fitInitialViewport', () => {
    setupCanvasEnvironment();
    const session = createWhiteboardSession();
    const r1 = session.elements.get('rectangle')!.createDefault({
      id: 'r1',
      x: 100,
      y: 100,
      width: 200,
      height: 120
    });
    session.commit(s => ({ ...s, elements: [r1] }));

    const { rerender } = render(
      <StrictMode>
        <Whiteboard
          session={session}
          mode="edit"
          allowNavigation
          fitInitialViewport
          measureEnv={createMockMeasureEnv()}
        />
      </StrictMode>
    );

    // Initial fit on default viewport centers content capped at 100%
    expect(session.getViewport().zoom).toBe(1);
    expect(session.getViewport().scrollX).toBe(200);
    expect(session.getViewport().scrollY).toBe(140);

    // Zoom control: +, -, reset 100%
    fireEvent.click(screen.getByTestId('wb-zoom-in'));
    expect(session.getViewport().zoom).toBeCloseTo(1.25, 2);
    expect(screen.getByTestId('wb-zoom-reset').textContent).toBe('125%');

    fireEvent.click(screen.getByTestId('wb-zoom-reset'));
    expect(session.getViewport().zoom).toBe(1);
    expect(screen.getByTestId('wb-zoom-reset').textContent).toBe('100%');

    // Pan far away -> "Back to content" appears and clicking it brings content back
    act(() => {
      session.setViewport({ scrollX: -5000, scrollY: -5000, zoom: 1 });
    });
    const backBtn = screen.getByTestId('wb-back-to-content');
    expect(backBtn).toBeTruthy();
    fireEvent.click(backBtn);
    expect(screen.queryByTestId('wb-back-to-content')).toBeNull();

    // Right-click in edit mode shows editing + navigation actions
    const canvasArea = screen.getByTestId('whiteboard-canvas-area');
    fireEvent.contextMenu(canvasArea, { clientX: 100, clientY: 100 });
    expect(screen.getByText(/Duplicate/)).toBeTruthy();
    expect(screen.getByText(/Zoom to Fit/)).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });

    // View mode hides style panel and right-click context menu shows navigation only
    rerender(
      <StrictMode>
        <Whiteboard
          session={session}
          mode="view"
          allowNavigation
          measureEnv={createMockMeasureEnv()}
        />
      </StrictMode>
    );
    expect(screen.queryByTestId('whiteboard-style-panel')).toBeNull();
    expect(screen.getByTestId('whiteboard-zoom-control')).toBeTruthy();
    fireEvent.contextMenu(canvasArea, { clientX: 120, clientY: 120 });
    expect(screen.queryByText(/Duplicate/)).toBeNull();
    expect(screen.queryByText(/Delete/)).toBeNull();
    expect(screen.getByText(/Zoom to Fit/)).toBeTruthy();

    // Disabling navigation hides zoom control and does not open an all-disabled context menu
    rerender(
      <StrictMode>
        <Whiteboard
          session={session}
          mode="view"
          allowNavigation={false}
          measureEnv={createMockMeasureEnv()}
        />
      </StrictMode>
    );
    expect(screen.queryByTestId('whiteboard-zoom-control')).toBeNull();
    fireEvent.contextMenu(canvasArea, { clientX: 120, clientY: 120 });
    expect(screen.queryByTestId('context-menu')).toBeNull();
  });

  it('applies style-panel extraStyle to text and arrow tools, updates pending text styles without blur, and focuses canvas after swatch click', () => {
    setupCanvasEnvironment();
    const session = createWhiteboardSession();
    render(
      <StrictMode>
        <Whiteboard session={session} measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );

    const canvasArea = screen.getByTestId('whiteboard-canvas-area');

    // Text tool honors style panel font, fontSize, and align
    fireEvent.click(screen.getByTestId('wb-tool-text'));
    fireEvent.click(screen.getByRole('radio', { name: 'Handwritten font' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Extra large (36px)' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Align right' }));

    fireEvent.pointerDown(canvasArea, { clientX: 200, clientY: 180, pointerId: 1, button: 0 });
    fireEvent.pointerUp(canvasArea, { clientX: 200, clientY: 180, pointerId: 1, button: 0 });

    const editor = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;
    // Style panel remains visible during new text creation and updates style without closing editor
    expect(screen.getByTestId('whiteboard-style-panel')).toBeTruthy();
    fireEvent.mouseDown(screen.getByTestId('wb-style-stroke-red'));
    fireEvent.click(screen.getByTestId('wb-style-stroke-red'));
    expect(screen.getByTestId('whiteboard-text-editor')).toBeTruthy();

    fireEvent.change(editor, { target: { value: 'Styled Note' } });
    fireEvent.keyDown(editor, { key: 'Escape' });

    const createdText = session.getElements().find(el => el.type === 'text') as TextElement;
    expect(createdText).toMatchObject({
      text: 'Styled Note',
      font: 'hand',
      fontSize: 36,
      align: 'right',
      style: { stroke: 'red' }
    });

    // Deselect createdText on empty canvas, then Arrow tool honors style panel startHead and endHead
    fireEvent.pointerDown(canvasArea, { clientX: 10, clientY: 10, pointerId: 2, button: 0 });
    fireEvent.pointerUp(canvasArea, { clientX: 10, clientY: 10, pointerId: 2, button: 0 });
    fireEvent.click(screen.getByTestId('wb-tool-arrow'));
    const startHeadSection = screen.getByTestId('wb-style-startHead');
    const endHeadSection = screen.getByTestId('wb-style-endHead');
    fireEvent.click(startHeadSection.querySelector('[aria-label="Arrowhead"]')!);
    fireEvent.click(endHeadSection.querySelector('[aria-label="No arrowhead"]')!);

    fireEvent.pointerDown(canvasArea, { clientX: 80, clientY: 80, pointerId: 2, button: 0 });
    fireEvent.pointerMove(canvasArea, { clientX: 260, clientY: 80, pointerId: 2, button: 0 });
    fireEvent.pointerUp(canvasArea, { clientX: 260, clientY: 80, pointerId: 2, button: 0 });

    const createdArrow = session.getElements().find(el => el.type === 'arrow') as ArrowElement;
    expect(createdArrow).toMatchObject({ startHead: 'arrow', endHead: 'none', pathType: 'curved' });

    // Switching Line type control updates arrow pathType while keeping points, and works for line tool defaults
    const pathTypeSection = screen.getByTestId('wb-style-pathType');
    fireEvent.click(pathTypeSection.querySelector('[aria-label="Elbow line"]')!);
    fireEvent.click(screen.getByTestId('wb-tool-line'));
    expect(screen.getByTestId('wb-style-pathType')).toBeTruthy();
    fireEvent.pointerDown(canvasArea, { clientX: 60, clientY: 220, pointerId: 2, button: 0 });
    fireEvent.pointerMove(canvasArea, { clientX: 180, clientY: 260, pointerId: 2, button: 0 });
    fireEvent.pointerUp(canvasArea, { clientX: 180, clientY: 260, pointerId: 2, button: 0 });
    expect(session.getElements().find(el => el.type === 'line')).toMatchObject({
      pathType: 'elbow'
    });

    // Pointer click on swatch returns focus to canvas so Space immediately enables pan cursor
    fireEvent.pointerDown(screen.getByTestId('wb-style-stroke-blue'));
    fireEvent.click(screen.getByTestId('wb-style-stroke-blue'), { detail: 1 });
    expect(document.activeElement).toBe(canvasArea);
    fireEvent.keyDown(canvasArea, { key: ' ', code: 'Space' });
    expect(canvasArea.style.cursor).toBe('grab');
    fireEvent.keyUp(canvasArea, { key: ' ', code: 'Space' });
  });

  it('commits or closes text edits on mode/readOnly/isActive switches, resets stale draft after undo, keeps style panel arrows from nudging, unbinds nudged arrows, and clears editingGroupId on duplicate', () => {
    setupCanvasEnvironment();
    const session = createWhiteboardSession();
    const r1 = {
      ...session.elements.get('rectangle')!.createDefault({
        id: 'r1',
        x: 100,
        y: 100,
        width: 120,
        height: 80
      }),
      groupIds: ['g1']
    };
    const r2 = {
      ...session.elements.get('rectangle')!.createDefault({
        id: 'r2',
        x: 300,
        y: 100,
        width: 120,
        height: 80
      }),
      groupIds: ['g1']
    };
    const t1 = {
      ...session.elements.get('text')!.createDefault({
        id: 't1',
        x: 100,
        y: 260,
        text: 'v1'
      }),
      width: 40,
      height: 24
    };
    const boundArrow = {
      ...session.elements.get('arrow')!.createDefault({
        id: 'a1',
        x: 220,
        y: 140,
        points: [
          [0, 0],
          [80, 0]
        ],
        startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit' }
      }),
      width: 80,
      height: 0
    } as ArrowElement;
    session.commit(s => ({ ...s, elements: [r1, r2, t1, boundArrow] }));

    const measureEnv = createMockMeasureEnv();
    const { rerender } = render(
      <StrictMode>
        <Whiteboard session={session} mode="edit" isActive measureEnv={measureEnv} />
      </StrictMode>
    );
    const canvasArea = screen.getByTestId('whiteboard-canvas-area');

    // Undo after editing text does not leave stale draftState on next edit
    fireEvent.doubleClick(canvasArea, { clientX: 110, clientY: 265 });
    const ed1 = screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement;
    fireEvent.change(ed1, { target: { value: 'v2' } });
    fireEvent.keyDown(ed1, { key: 'Escape' });
    expect((session.getElement('t1') as TextElement).text).toBe('v2');

    fireEvent.keyDown(canvasArea, { key: 'z', ctrlKey: true });
    expect((session.getElement('t1') as TextElement).text).toBe('v1');

    fireEvent.doubleClick(canvasArea, { clientX: 110, clientY: 265 });
    expect((screen.getByTestId('whiteboard-text-editor') as HTMLTextAreaElement).value).toBe('v1');

    // Switching mode='view' mid-edit commits typed draft and closes textarea
    fireEvent.change(screen.getByTestId('whiteboard-text-editor'), {
      target: { value: 'Draft on view' }
    });
    rerender(
      <StrictMode>
        <Whiteboard session={session} mode="view" isActive measureEnv={measureEnv} />
      </StrictMode>
    );
    expect(screen.queryByTestId('whiteboard-text-editor')).toBeNull();
    expect((session.getElement('t1') as TextElement).text).toBe('Draft on view');

    // Switching isActive={false} mid-edit commits typed draft and closes textarea
    rerender(
      <StrictMode>
        <Whiteboard session={session} mode="edit" isActive measureEnv={measureEnv} />
      </StrictMode>
    );
    fireEvent.click(screen.getByTestId('wb-tool-select'));
    fireEvent.doubleClick(canvasArea, { clientX: 110, clientY: 265 });
    fireEvent.change(screen.getByTestId('whiteboard-text-editor'), {
      target: { value: 'Draft on hide' }
    });
    rerender(
      <StrictMode>
        <Whiteboard session={session} mode="edit" isActive={false} measureEnv={measureEnv} />
      </StrictMode>
    );
    expect(screen.queryByTestId('whiteboard-text-editor')).toBeNull();
    expect((session.getElement('t1') as TextElement).text).toBe('Draft on hide');

    // Calling session.setReadOnly(true) mid-edit cleanly unmounts textarea
    rerender(
      <StrictMode>
        <Whiteboard session={session} mode="edit" isActive measureEnv={measureEnv} />
      </StrictMode>
    );
    fireEvent.click(screen.getByTestId('wb-tool-select'));
    fireEvent.doubleClick(canvasArea, { clientX: 110, clientY: 265 });
    expect(screen.getByTestId('whiteboard-text-editor')).toBeTruthy();
    act(() => {
      session.setReadOnly(true);
    });
    expect(screen.queryByTestId('whiteboard-text-editor')).toBeNull();
    act(() => {
      session.setReadOnly(false);
    });
    fireEvent.click(screen.getByTestId('wb-tool-select'));

    // ArrowRight inside focused style panel control does NOT nudge selected shape
    fireEvent.pointerDown(canvasArea, { clientX: 100, clientY: 140, pointerId: 3, button: 0 });
    fireEvent.pointerUp(canvasArea, { clientX: 100, clientY: 140, pointerId: 3, button: 0 });
    const roughRadio = screen.getByRole('radio', { name: 'Sketch (roughness 1)' });
    roughRadio.focus();
    const r1XBefore = session.getElement('r1')!.x;
    fireEvent.keyDown(roughRadio, { key: 'ArrowRight' });
    expect(session.getElement('r1')!.x).toBe(r1XBefore);

    // Subselect a1 and nudge -> unbinds startBinding from r1
    fireEvent.pointerDown(canvasArea, { clientX: 250, clientY: 140, pointerId: 4, button: 0 });
    fireEvent.pointerUp(canvasArea, { clientX: 250, clientY: 140, pointerId: 4, button: 0 });
    canvasArea.focus();
    fireEvent.keyDown(canvasArea, { key: 'ArrowRight' });
    expect((session.getElement('a1') as ArrowElement).startBinding).toBeUndefined();

    // Enter group g1 (double click r1), Ctrl+D duplicates single element with empty groupIds and exits editingGroupId
    fireEvent.doubleClick(canvasArea, { clientX: 100, clientY: 140 });
    fireEvent.keyDown(canvasArea, { key: 'd', ctrlKey: true });
    const dupRect = session.getElements()[session.getElements().length - 1];
    expect(dupRect.type).toBe('rectangle');
    expect(dupRect.groupIds).toEqual([]);
    fireEvent.doubleClick(canvasArea, { clientX: dupRect.x + 2, clientY: dupRect.y + 40 });
    expect(screen.getByTestId('whiteboard-text-editor')).toBeTruthy();
  });

  it('renders bordered colour swatches, floating bottom dock, and overflow more menu (including in read-only mode)', () => {
    setupCanvasEnvironment();
    const session = createWhiteboardSession();
    const onExport = vi.fn();

    const { rerender } = render(
      <StrictMode>
        <Whiteboard session={session} measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );

    // Without moreMenuItems, wb-more is hidden
    expect(screen.queryByTestId('wb-more')).toBeNull();

    // Color swatches render visible bordered colour squares without conflicting padding classes
    fireEvent.click(screen.getByTestId('wb-tool-rectangle'));
    const blueSwatch = screen.getByTestId('wb-style-stroke-blue');
    expect(blueSwatch.className).toContain('h-5!');
    expect(blueSwatch.className).toContain('w-5!');
    const colorSquare = blueSwatch.querySelector('span');
    expect(colorSquare).toBeTruthy();
    expect(colorSquare?.className).toContain('border-border-muted');
    expect(colorSquare?.style.backgroundColor).toBe('var(--color-wb-stroke-blue)');

    // Toolbar sits inside the floating bottom dock with container query responsive layout
    const toolbar = screen.getByTestId('whiteboard-toolbar');
    expect(toolbar.className).toContain('bg-bg-elevated');
    expect(toolbar.className).toContain('flex-wrap');
    expect(screen.getByTestId('whiteboard-bottom-dock').className).toContain('pointer-events-none');
    expect(screen.getByTestId('wb-tool-rectangle').className).toContain('h-7!');
    expect(screen.getByTestId('wb-tool-rectangle').className).toContain('p-0!');

    // Pointer down on toolbar / zoom buttons does not start a canvas gesture or create elements
    fireEvent.pointerDown(toolbar, { clientX: 400, clientY: 560, pointerId: 1, button: 0 });
    fireEvent.pointerUp(toolbar, { clientX: 400, clientY: 560, pointerId: 1, button: 0 });
    expect(session.getElements()).toHaveLength(0);

    // Empty moreMenuItems still hides wb-more
    rerender(
      <StrictMode>
        <Whiteboard session={session} moreMenuItems={[]} measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );
    expect(screen.queryByTestId('wb-more')).toBeNull();

    // Non-empty moreMenuItems shows wb-more, opens ContextMenu, and runs item
    const items = [{ label: 'Export PNG', onClick: onExport }];
    rerender(
      <StrictMode>
        <Whiteboard session={session} moreMenuItems={items} measureEnv={createMockMeasureEnv()} />
      </StrictMode>
    );

    const moreBtn = screen.getByTestId('wb-more');
    fireEvent.click(moreBtn);
    const menuItem = screen.getByRole('menuitem', { name: 'Export PNG' });
    expect(menuItem).toBeTruthy();

    // Escape closes the more menu and returns focus to the canvas
    fireEvent.keyDown(menuItem, { key: 'Escape' });
    expect(screen.queryByRole('menuitem', { name: 'Export PNG' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('whiteboard-canvas-area'));

    // Clicking the menu item runs its handler and closes the menu
    fireEvent.click(moreBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export PNG' }));
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menuitem', { name: 'Export PNG' })).toBeNull();

    // Read-only board keeps wb-more enabled while blocking edits
    act(() => {
      session.setReadOnly(true);
    });
    expect((screen.getByTestId('wb-tool-rectangle') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('wb-more') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('wb-more'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export PNG' }));
    expect(onExport).toHaveBeenCalledTimes(2);
  });
});
