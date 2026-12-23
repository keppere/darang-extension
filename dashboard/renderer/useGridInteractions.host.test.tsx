// @vitest-environment happy-dom
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import React, { useRef, StrictMode } from 'react';
import type { DashboardDocument, DashboardWidget } from '@shared/types/query.types';
import { useDashboardStore } from './dashboard.store';
import { useGridInteractions, type UseGridInteractionsResult } from './useGridInteractions';
import { WidgetCard } from './WidgetCard';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const deepProxy: unknown = new Proxy(() => Promise.resolve({ success: true, data: null }), {
    get: () => deepProxy,
    apply: () => Promise.resolve({ success: true, data: null })
  });
  w.window.electron = deepProxy;
});

let chartRendererRenderCount = 0;
vi.mock('./ChartRenderer', () => ({
  ChartRenderer: ({ widget }: { widget: DashboardWidget }) => {
    chartRendererRenderCount++;
    return <div data-testid={`chart-renderer-${widget.id}`} />;
  }
}));

interface ProbeProps {
  tabId: string;
  isEditMode?: boolean;
  rowHeight?: number;
  onInteractions?: (res: UseGridInteractionsResult) => void;
}

function Probe({ tabId, isEditMode = true, rowHeight = 100, onInteractions }: ProbeProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const interactions = useGridInteractions({
    tabId,
    isEditMode,
    containerRef,
    rowHeight
  });

  if (onInteractions) {
    onInteractions(interactions);
  }

  const widgets = useDashboardStore(s => s.dashboards[tabId]?.widgets ?? []);

  return (
    <div
      ref={el => {
        if (el) {
          el.getBoundingClientRect = () => ({
            width: 1200,
            height: 600,
            top: 0,
            left: 0,
            right: 1200,
            bottom: 600,
            x: 0,
            y: 0,
            toJSON: () => {}
          });
        }
        (containerRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
      }}
      data-testid="grid-container"
    >
      <div data-testid="live-region" aria-live="polite">
        {interactions.announcement}
      </div>
      {widgets.map(w => (
        <div key={w.id} data-testid={`widget-wrapper-${w.id}`}>
          <button
            data-testid={`drag-handle-${w.id}`}
            onMouseDown={e => interactions.onDragStart(e, w)}
            onKeyDown={e => interactions.onKeyDown(e, w)}
          >
            Drag {w.title}
          </button>
          <button
            data-testid={`resize-handle-${w.id}`}
            onMouseDown={e => interactions.onResizeStart(e, w)}
          >
            Resize {w.title}
          </button>
        </div>
      ))}
    </div>
  );
}

describe('useGridInteractions', () => {
  const tabId = 'test-dashboard-tab';

  const makeDoc = (widgets: DashboardWidget[]): DashboardDocument => ({
    version: 2,
    metadata: {
      title: 'Test Dashboard',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    },
    timeRange: { from: 'now-1h', to: 'now', relative: '1h' },
    refreshInterval: 'off',
    variables: [],
    widgets
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useDashboardStore.setState({ dashboards: {}, savedHashes: {}, loadErrors: {} });
    chartRendererRenderCount = 0;
  });

  afterEach(() => {
    cleanup();
  });

  it('a drag that drops onto another widget commits both boxes in one updateWidgetLayouts call and the document is dirty once', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'Revenue', type: 'line', sql: '', x: 0, y: 0, w: 4, h: 3 },
      { id: 'w-2', title: 'Orders', type: 'bar', sql: '', x: 4, y: 0, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));
    useDashboardStore.getState().markSaved(tabId);
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(false);

    const updateSpy = vi.spyOn(useDashboardStore.getState(), 'updateWidgetLayouts');

    render(<Probe tabId={tabId} />);

    const handle = screen.getByTestId('drag-handle-w-1');
    // Mouse down at (100, 100)
    fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 100 });

    // Drag +400px X (+4 columns, onto w-2 at column 4)
    fireEvent.mouseMove(document, { clientX: 500, clientY: 100 });
    // Release
    fireEvent.mouseUp(document);

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith(tabId, [
      { id: 'w-1', x: 4, y: 0, w: 4, h: 3 },
      { id: 'w-2', x: 4, y: 3, w: 4, h: 3 }
    ]);

    expect(useDashboardStore.getState().isDirty(tabId)).toBe(true);
    const updated = useDashboardStore.getState().dashboards[tabId]?.widgets;
    expect(updated?.find(w => w.id === 'w-1')?.x).toBe(4);
    expect(updated?.find(w => w.id === 'w-2')?.y).toBe(3);
  });

  it('a drag onto free space moves only that widget', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'Revenue', type: 'line', sql: '', x: 0, y: 0, w: 4, h: 3 },
      { id: 'w-2', title: 'Orders', type: 'bar', sql: '', x: 4, y: 0, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));
    useDashboardStore.getState().markSaved(tabId);

    const updateSpy = vi.spyOn(useDashboardStore.getState(), 'updateWidgetLayouts');

    render(<Probe tabId={tabId} />);

    const handle = screen.getByTestId('drag-handle-w-1');
    // Mouse down at (100, 100)
    fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 100 });

    // Move down by +500px Y (+5 rows, to y: 5)
    fireEvent.mouseMove(document, { clientX: 100, clientY: 600 });
    fireEvent.mouseUp(document);

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith(tabId, [{ id: 'w-1', x: 0, y: 5, w: 4, h: 3 }]);

    const updated = useDashboardStore.getState().dashboards[tabId]?.widgets;
    expect(updated?.find(w => w.id === 'w-1')?.y).toBe(5);
    expect(updated?.find(w => w.id === 'w-2')?.y).toBe(0);
  });

  it('Escape cancels without a write', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'Revenue', type: 'line', sql: '', x: 0, y: 0, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));
    useDashboardStore.getState().markSaved(tabId);

    const updateSpy = vi.spyOn(useDashboardStore.getState(), 'updateWidgetLayouts');

    render(<Probe tabId={tabId} />);

    const handle = screen.getByTestId('drag-handle-w-1');
    fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.mouseMove(document, { clientX: 300, clientY: 300 });

    // Cancel with Escape
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.mouseUp(document);

    expect(updateSpy).not.toHaveBeenCalled();
    expect(useDashboardStore.getState().isDirty(tabId)).toBe(false);
  });

  it('a mouse-up with no movement writes nothing', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'Revenue', type: 'line', sql: '', x: 0, y: 0, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));

    const updateSpy = vi.spyOn(useDashboardStore.getState(), 'updateWidgetLayouts');

    render(<Probe tabId={tabId} />);

    const handle = screen.getByTestId('drag-handle-w-1');
    fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.mouseUp(document);

    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('resize clamps to the minimum and the right edge and pushes what it grows over', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'Top Box', type: 'line', sql: '', x: 4, y: 0, w: 4, h: 3 },
      { id: 'w-2', title: 'Bottom Box', type: 'bar', sql: '', x: 0, y: 3, w: 8, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));

    const updateSpy = vi.spyOn(useDashboardStore.getState(), 'updateWidgetLayouts');

    const { rerender } = render(<Probe tabId={tabId} />);
    const resizeHandle = screen.getByTestId('resize-handle-w-1');

    // 1. Resize expanding to the right edge: x is 4, w is 4. Max w is 12 - 4 = 8.
    // Move +1000px X (+10 cols)
    fireEvent.mouseDown(resizeHandle, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.mouseMove(document, { clientX: 1100, clientY: 100 });
    fireEvent.mouseUp(document);

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith(
      tabId,
      expect.arrayContaining([{ id: 'w-1', x: 4, y: 0, w: 8, h: 3 }])
    );

    // 2. Grow downwards over w-2: resize down by +200px Y (+2 rows, h becomes 5, covering y=0..5)
    updateSpy.mockClear();
    rerender(<Probe tabId={tabId} />);
    const docAfterExpand = useDashboardStore.getState().dashboards[tabId];
    const currentW1 = docAfterExpand?.widgets.find(w => w.id === 'w-1');
    expect(currentW1).toBeDefined();
    if (!currentW1) throw new Error('w-1 not found');

    fireEvent.mouseDown(screen.getByTestId('resize-handle-w-1'), {
      button: 0,
      clientX: 100,
      clientY: 100
    });
    fireEvent.mouseMove(document, { clientX: 100, clientY: 300 }); // +200px Y = +2 rows
    fireEvent.mouseUp(document);

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith(tabId, [
      { id: 'w-1', x: currentW1.x, y: 0, w: currentW1.w, h: 5 },
      { id: 'w-2', x: 0, y: 5, w: 8, h: 3 }
    ]);

    // 3. Shrink to minimums: move -1000px in both axes
    updateSpy.mockClear();
    rerender(<Probe tabId={tabId} />);
    fireEvent.mouseDown(screen.getByTestId('resize-handle-w-1'), {
      button: 0,
      clientX: 500,
      clientY: 500
    });
    fireEvent.mouseMove(document, { clientX: -600, clientY: -600 });
    fireEvent.mouseUp(document);

    expect(updateSpy).toHaveBeenCalledWith(
      tabId,
      expect.arrayContaining([expect.objectContaining({ id: 'w-1', w: 2, h: 2 })])
    );
  });

  it('unmount mid-drag removes every listener and writes nothing', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'Revenue', type: 'line', sql: '', x: 0, y: 0, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));

    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const updateSpy = vi.spyOn(useDashboardStore.getState(), 'updateWidgetLayouts');

    const { unmount } = render(<Probe tabId={tabId} />);

    const handle = screen.getByTestId('drag-handle-w-1');
    fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.mouseMove(document, { clientX: 300, clientY: 300 });

    unmount();

    expect(removeSpy).toHaveBeenCalledWith('mousemove', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('mouseup', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('turning edit mode off mid-drag cancels', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'Revenue', type: 'line', sql: '', x: 0, y: 0, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));

    const updateSpy = vi.spyOn(useDashboardStore.getState(), 'updateWidgetLayouts');
    const latestInteractions: { current: UseGridInteractionsResult | null } = { current: null };

    const { rerender } = render(
      <Probe
        tabId={tabId}
        isEditMode={true}
        onInteractions={res => {
          latestInteractions.current = res;
        }}
      />
    );

    const handle = screen.getByTestId('drag-handle-w-1');
    fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.mouseMove(document, { clientX: 300, clientY: 300 });
    expect(latestInteractions.current?.active).not.toBeNull();

    // Turn edit mode off
    rerender(
      <Probe
        tabId={tabId}
        isEditMode={false}
        onInteractions={res => {
          latestInteractions.current = res;
        }}
      />
    );

    expect(latestInteractions.current?.active).toBeNull();
    expect(latestInteractions.current?.preview).toBeNull();

    // Releasing the mouse now must write nothing
    fireEvent.mouseUp(document);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('StrictMode mount does not duplicate listeners', () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'Revenue', type: 'line', sql: '', x: 0, y: 0, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));

    render(
      <StrictMode>
        <Probe tabId={tabId} />
      </StrictMode>
    );

    // Idle: no document listeners registered
    const docMouseMoves = addSpy.mock.calls.filter(c => c[0] === 'mousemove');
    expect(docMouseMoves.length).toBe(0);

    // Start drag
    const handle = screen.getByTestId('drag-handle-w-1');
    fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 100 });

    const activeMoves = addSpy.mock.calls.filter(c => c[0] === 'mousemove');
    expect(activeMoves.length).toBe(1);

    fireEvent.mouseUp(document);
  });

  it('keyboard move, shift-resize, Home, edge clamps, announcement text, preventDefault only for handled keys', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'Revenue', type: 'line', sql: '', x: 2, y: 1, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));

    const updateSpy = vi.spyOn(useDashboardStore.getState(), 'updateWidgetLayouts');

    render(<Probe tabId={tabId} />);
    const handle = screen.getByTestId('drag-handle-w-1');

    // 1. ArrowRight move
    const arrowRight = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      cancelable: true,
      bubbles: true
    });
    act(() => {
      handle.dispatchEvent(arrowRight);
    });
    expect(arrowRight.defaultPrevented).toBe(true);
    expect(updateSpy).toHaveBeenCalledWith(tabId, [{ id: 'w-1', x: 3, y: 1, w: 4, h: 3 }]);
    expect(screen.getByTestId('live-region').textContent).toBe('Revenue moved to column 4, row 2');

    // 2. Shift+ArrowDown resize
    updateSpy.mockClear();
    const shiftArrowDown = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      shiftKey: true,
      cancelable: true,
      bubbles: true
    });
    act(() => {
      handle.dispatchEvent(shiftArrowDown);
    });
    expect(shiftArrowDown.defaultPrevented).toBe(true);
    expect(updateSpy).toHaveBeenCalledWith(tabId, [{ id: 'w-1', x: 3, y: 1, w: 4, h: 4 }]);
    expect(screen.getByTestId('live-region').textContent).toBe('Revenue resized to 4 by 4');

    // 3. Home key: move to column 0
    updateSpy.mockClear();
    const home = new KeyboardEvent('keydown', { key: 'Home', cancelable: true, bubbles: true });
    act(() => {
      handle.dispatchEvent(home);
    });
    expect(home.defaultPrevented).toBe(true);
    expect(updateSpy).toHaveBeenCalledWith(tabId, [{ id: 'w-1', x: 0, y: 1, w: 4, h: 4 }]);
    expect(screen.getByTestId('live-region').textContent).toBe('Revenue moved to column 1, row 2');

    // 4. Edge clamp: already at x=0, pressing ArrowLeft
    updateSpy.mockClear();
    const arrowLeft = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      cancelable: true,
      bubbles: true
    });
    act(() => {
      handle.dispatchEvent(arrowLeft);
    });
    expect(arrowLeft.defaultPrevented).toBe(true);
    // Position didn't change from 0, so no store update
    expect(updateSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('live-region').textContent).toBe('Revenue moved to column 1, row 2');

    // 5. Unhandled key: Tab
    const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true, bubbles: true });
    act(() => {
      handle.dispatchEvent(tabEvent);
    });
    expect(tabEvent.defaultPrevented).toBe(false);
  });

  it('ignores modified keys, Shift+Home, and keys that do not come from the handle itself', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'Revenue', type: 'line', sql: '', x: 4, y: 1, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));
    const updateSpy = vi.spyOn(useDashboardStore.getState(), 'updateWidgetLayouts');

    render(<Probe tabId={tabId} />);
    const handle = screen.getByTestId('drag-handle-w-1');

    const press = (init: KeyboardEventInit, target: Element = handle) => {
      const ev = new KeyboardEvent('keydown', { cancelable: true, bubbles: true, ...init });
      act(() => {
        target.dispatchEvent(ev);
      });
      return ev;
    };

    for (const mod of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
      const ev = press({ key: 'ArrowLeft', ...mod });
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(press({ key: 'Home', shiftKey: true }).defaultPrevented).toBe(false);
    expect(updateSpy).not.toHaveBeenCalled();

    // A key that bubbles up from a child control (a button inside the handle) is not ours.
    const child = document.createElement('input');
    handle.appendChild(child);
    expect(press({ key: 'ArrowLeft' }, child).defaultPrevented).toBe(false);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('stays silent when a key does not change the layout (already at the edge)', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'Revenue', type: 'line', sql: '', x: 0, y: 0, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));
    render(<Probe tabId={tabId} />);
    const handle = screen.getByTestId('drag-handle-w-1');

    act(() => {
      handle.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true, bubbles: true })
      );
    });

    expect(screen.getByTestId('live-region').textContent).toBe('');
  });

  it('a drag past the grid edges is clamped, never stored outside the grid', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'A', type: 'line', sql: '', x: 1, y: 1, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));
    render(<Probe tabId={tabId} />);

    fireEvent.mouseDown(screen.getByTestId('drag-handle-w-1'), {
      clientX: 500,
      clientY: 500,
      button: 0
    });
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: -5000, clientY: -5000 }));
    });
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    });

    const w = useDashboardStore.getState().getDocument(tabId)!.widgets[0];
    expect(w.x).toBe(0);
    expect(w.y).toBe(0);
  });

  it('a secondary button release does not end the drag', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'A', type: 'line', sql: '', x: 0, y: 0, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));
    render(<Probe tabId={tabId} />);

    fireEvent.mouseDown(screen.getByTestId('drag-handle-w-1'), {
      clientX: 0,
      clientY: 0,
      button: 0
    });
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 0 }));
    });
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
    });
    expect(useDashboardStore.getState().getDocument(tabId)!.widgets[0].x).toBe(0);

    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    });
    expect(useDashboardStore.getState().getDocument(tabId)!.widgets[0].x).toBe(3);
  });

  it('switching to another tab mid-drag cancels the drag instead of writing to the new tab', () => {
    const a: DashboardWidget[] = [
      { id: 'a-1', title: 'A', type: 'line', sql: '', x: 0, y: 0, w: 4, h: 3 }
    ];
    const b: DashboardWidget[] = [
      { id: 'b-1', title: 'B', type: 'line', sql: '', x: 0, y: 0, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard('tab-a', makeDoc(a));
    useDashboardStore.getState().loadDashboard('tab-b', makeDoc(b));

    const { rerender } = render(<Probe tabId="tab-a" />);
    fireEvent.mouseDown(screen.getByTestId('drag-handle-a-1'), {
      clientX: 0,
      clientY: 0,
      button: 0
    });
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 0 }));
    });

    rerender(<Probe tabId="tab-b" />);
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    });

    expect(useDashboardStore.getState().getDocument('tab-a')!.widgets[0].x).toBe(0);
    expect(useDashboardStore.getState().getDocument('tab-b')!.widgets[0].x).toBe(0);
  });

  it('view mode ignores everything', () => {
    const widgets: DashboardWidget[] = [
      { id: 'w-1', title: 'Revenue', type: 'line', sql: '', x: 0, y: 0, w: 4, h: 3 }
    ];
    useDashboardStore.getState().loadDashboard(tabId, makeDoc(widgets));

    const addSpy = vi.spyOn(document, 'addEventListener');
    const updateSpy = vi.spyOn(useDashboardStore.getState(), 'updateWidgetLayouts');

    render(<Probe tabId={tabId} isEditMode={false} />);

    const handle = screen.getByTestId('drag-handle-w-1');

    // Mouse down in view mode does nothing
    fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 100 });
    const moves = addSpy.mock.calls.filter(c => c[0] === 'mousemove');
    expect(moves.length).toBe(0);

    // Keyboard in view mode does nothing and is not prevented
    const arrow = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      cancelable: true,
      bubbles: true
    });
    handle.dispatchEvent(arrow);
    expect(arrow.defaultPrevented).toBe(false);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('WidgetCard memo: rerender with the same props does not re-render the body', () => {
    const widget: DashboardWidget = {
      id: 'w-memo',
      title: 'Memo Widget',
      type: 'line',
      sql: 'SELECT 1',
      x: 0,
      y: 0,
      w: 6,
      h: 4
    };

    const fn = vi.fn();
    const asyncFn = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <WidgetCard
        widget={widget}
        tabId={tabId}
        isEditMode={false}
        theme="dark"
        rowHeight={100}
        layout={null}
        dragOffset={null}
        onDragStart={fn}
        onResizeStart={fn}
        onKeyDown={fn}
        onConfigure={fn}
        onFullscreen={fn}
        executeWidgetQuery={asyncFn}
      />
    );

    expect(chartRendererRenderCount).toBe(1);

    // Re-render with the exact same props
    rerender(
      <WidgetCard
        widget={widget}
        tabId={tabId}
        isEditMode={false}
        theme="dark"
        rowHeight={100}
        layout={null}
        dragOffset={null}
        onDragStart={fn}
        onResizeStart={fn}
        onKeyDown={fn}
        onConfigure={fn}
        onFullscreen={fn}
        executeWidgetQuery={asyncFn}
      />
    );

    // Body did NOT re-render
    expect(chartRendererRenderCount).toBe(1);

    // Re-render with updated widget object
    rerender(
      <WidgetCard
        widget={{ ...widget, title: 'Updated Title' }}
        tabId={tabId}
        isEditMode={false}
        theme="dark"
        rowHeight={100}
        layout={null}
        dragOffset={null}
        onDragStart={fn}
        onResizeStart={fn}
        onKeyDown={fn}
        onConfigure={fn}
        onFullscreen={fn}
        executeWidgetQuery={asyncFn}
      />
    );

    expect(chartRendererRenderCount).toBe(2);
  });
});
