import { useState, useRef, useCallback, useEffect } from 'react';
import type { DashboardWidget } from '@shared/types/query.types';
import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';
import {
  GRID_COLUMNS,
  MIN_WIDGET_W,
  MIN_WIDGET_H,
  type LayoutBox,
  resolveCollisions,
  moveBy,
  resizeBy,
  changedBoxes
} from './layout/gridLayout';

export interface UseGridInteractionsOptions {
  tabId: string;
  isEditMode: boolean;
  isStacked?: boolean;
  containerRef: React.RefObject<HTMLDivElement | null>;
  rowHeight: number;
}

export interface ActiveInteraction {
  kind: 'drag' | 'resize';
  widgetId: string;
  deltaX: number;
  deltaY: number;
}

export interface UseGridInteractionsResult {
  /** Preview while a mouse drag/resize is in progress (null otherwise). */
  active: ActiveInteraction | null;
  /** Where every widget WILL be if released now (pushed widgets included); null when idle. */
  preview: Record<string, { x: number; y: number; w: number; h: number }> | null;
  onDragStart(e: React.MouseEvent, widget: DashboardWidget): void;
  onResizeStart(e: React.MouseEvent, widget: DashboardWidget): void;
  onKeyDown(e: React.KeyboardEvent, widget: DashboardWidget): void;
  /** Polite live-region text for the last keyboard change ("Revenue moved to column 3, row 2"). */
  announcement: string;
}

/** The layout of every widget in the store, plus `current` when the store does not hold it (yet). */
function snapshotBoxesFor(widgets: DashboardWidget[], current: DashboardWidget): LayoutBox[] {
  const boxes: LayoutBox[] = widgets.map(w => ({ id: w.id, x: w.x, y: w.y, w: w.w, h: w.h }));
  if (!widgets.some(w => w.id === current.id)) {
    boxes.push({ id: current.id, x: current.x, y: current.y, w: current.w, h: current.h });
  }
  return boxes;
}

export function useGridInteractions({
  tabId,
  isEditMode,
  isStacked = false,
  containerRef,
  rowHeight
}: UseGridInteractionsOptions): UseGridInteractionsResult {
  const [active, setActive] = useState<ActiveInteraction | null>(null);
  const [preview, setPreview] = useState<Record<
    string,
    { x: number; y: number; w: number; h: number }
  > | null>(null);
  const [announcement, setAnnouncement] = useState<string>('');

  const cleanupRef = useRef<(() => void) | null>(null);
  // Handlers outlive a render (a drag spans many), so they read the latest props through refs
  // that are refreshed after every commit.
  const latestRef = useRef({ tabId, isEditMode, isStacked, rowHeight });
  useEffect(() => {
    latestRef.current = { tabId, isEditMode, isStacked, rowHeight };
  });

  // Cleanup on unmount or when isEditMode turns false or isStacked turns true
  useEffect(() => {
    if ((!isEditMode || isStacked) && cleanupRef.current) {
      cleanupRef.current();
      cleanupRef.current = null;
      setActive(null);
      setPreview(null);
    }
    return () => {
      if (cleanupRef.current) {
        cleanupRef.current();
        cleanupRef.current = null;
        setActive(null);
        setPreview(null);
      }
    };
  }, [isEditMode, isStacked, tabId]);

  const startInteraction = useCallback(
    (kind: 'drag' | 'resize', widget: DashboardWidget, startX: number, startY: number) => {
      const container = containerRef.current;
      if (!container) return;

      if (cleanupRef.current) {
        cleanupRef.current();
        cleanupRef.current = null;
      }

      const doc = useDashboardStore.getState().dashboards[latestRef.current.tabId];
      const snapshotWidgets = doc?.widgets ?? [];
      const currentWidget = snapshotWidgets.find(w => w.id === widget.id) ?? widget;
      const snapshotBoxes = snapshotBoxesFor(snapshotWidgets, currentWidget);

      const initialPreview: Record<string, { x: number; y: number; w: number; h: number }> = {};
      for (const b of snapshotBoxes) {
        initialPreview[b.id] = { x: b.x, y: b.y, w: b.w, h: b.h };
      }

      setActive({
        kind,
        widgetId: currentWidget.id,
        deltaX: 0,
        deltaY: 0
      });
      setPreview(initialPreview);

      // Measured once: reading layout on every mouse move forces a synchronous reflow.
      const startRect = container.getBoundingClientRect();
      const colWidth = startRect.width > 0 ? startRect.width / GRID_COLUMNS : 100;

      let latestResolved: LayoutBox[] = snapshotBoxes;

      const handleMouseMove = (moveEvent: MouseEvent) => {
        const mouseDeltaX = moveEvent.clientX - startX;
        const mouseDeltaY = moveEvent.clientY - startY;

        let movedBox: LayoutBox;
        if (kind === 'drag') {
          const gridDeltaX = Math.round(mouseDeltaX / colWidth);
          const gridDeltaY = Math.round(mouseDeltaY / latestRef.current.rowHeight);
          movedBox = {
            id: currentWidget.id,
            x: currentWidget.x + gridDeltaX,
            y: currentWidget.y + gridDeltaY,
            w: currentWidget.w,
            h: currentWidget.h
          };
        } else {
          const gridDeltaW = Math.round(mouseDeltaX / colWidth);
          const gridDeltaH = Math.round(mouseDeltaY / latestRef.current.rowHeight);
          const maxW = GRID_COLUMNS - currentWidget.x;
          const targetW = Math.max(MIN_WIDGET_W, Math.min(maxW, currentWidget.w + gridDeltaW));
          const targetH = Math.max(MIN_WIDGET_H, currentWidget.h + gridDeltaH);
          movedBox = {
            id: currentWidget.id,
            x: currentWidget.x,
            y: currentWidget.y,
            w: targetW,
            h: targetH
          };
        }

        const resolved = resolveCollisions(snapshotBoxes, movedBox);
        latestResolved = resolved;

        const nextPreview: Record<string, { x: number; y: number; w: number; h: number }> = {};
        for (const b of resolved) {
          nextPreview[b.id] = { x: b.x, y: b.y, w: b.w, h: b.h };
        }

        setActive({
          kind,
          widgetId: currentWidget.id,
          deltaX: mouseDeltaX,
          deltaY: mouseDeltaY
        });
        setPreview(nextPreview);
      };

      const cleanup = () => {
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
        document.removeEventListener('keydown', handleDocKeyDown);
      };

      const handleMouseUp = (upEvent: MouseEvent) => {
        // Another button released while the primary one is still held does not end the drag.
        if (upEvent.button !== 0) return;
        cleanup();
        cleanupRef.current = null;
        setActive(null);
        setPreview(null);

        const changed = changedBoxes(snapshotBoxes, latestResolved);
        if (changed.length > 0) {
          useDashboardStore.getState().updateWidgetLayouts(latestRef.current.tabId, changed);
        }
      };

      const handleDocKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault();
          cleanup();
          cleanupRef.current = null;
          setActive(null);
          setPreview(null);
        }
      };

      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      document.addEventListener('keydown', handleDocKeyDown);

      cleanupRef.current = cleanup;
    },
    [containerRef]
  );

  const onDragStart = useCallback(
    (e: React.MouseEvent, widget: DashboardWidget) => {
      if (!latestRef.current.isEditMode || latestRef.current.isStacked || e.button !== 0) return;
      e.preventDefault();
      startInteraction('drag', widget, e.clientX, e.clientY);
    },
    [startInteraction]
  );

  const onResizeStart = useCallback(
    (e: React.MouseEvent, widget: DashboardWidget) => {
      if (!latestRef.current.isEditMode || latestRef.current.isStacked || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      startInteraction('resize', widget, e.clientX, e.clientY);
    },
    [startInteraction]
  );

  const onKeyDown = useCallback((e: React.KeyboardEvent, widget: DashboardWidget) => {
    if (!latestRef.current.isEditMode || latestRef.current.isStacked) return;
    // Only keys pressed on the handle itself, and never the system/application shortcuts
    // (Alt+Left, Ctrl+Home...).
    if (e.target !== e.currentTarget) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;

    const key = e.key;
    const isArrow =
      key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown';
    const isHome = key === 'Home' && !e.shiftKey;

    if (!isArrow && !isHome) {
      return;
    }

    e.preventDefault();

    const currentTabId = latestRef.current.tabId;
    const doc = useDashboardStore.getState().dashboards[currentTabId];
    const snapshotWidgets = doc?.widgets ?? [];
    const currentWidget = snapshotWidgets.find(w => w.id === widget.id) ?? widget;
    const snapshotBoxes = snapshotBoxesFor(snapshotWidgets, currentWidget);
    const currentBox: LayoutBox = {
      id: currentWidget.id,
      x: currentWidget.x,
      y: currentWidget.y,
      w: currentWidget.w,
      h: currentWidget.h
    };

    let targetBox: LayoutBox;
    let isResize = false;

    if (e.shiftKey && isArrow) {
      isResize = true;
      let dw = 0;
      let dh = 0;
      if (key === 'ArrowLeft') dw = -1;
      else if (key === 'ArrowRight') dw = 1;
      else if (key === 'ArrowUp') dh = -1;
      else if (key === 'ArrowDown') dh = 1;
      targetBox = resizeBy(currentBox, dw, dh);
    } else {
      let dx = 0;
      let dy = 0;
      if (key === 'ArrowLeft') dx = -1;
      else if (key === 'ArrowRight') dx = 1;
      else if (key === 'ArrowUp') dy = -1;
      else if (key === 'ArrowDown') dy = 1;
      else if (isHome) dx = -currentBox.x;
      targetBox = moveBy(currentBox, dx, dy);
    }

    const resolved = resolveCollisions(snapshotBoxes, targetBox);
    const myResolved = resolved.find(b => b.id === currentWidget.id) ?? targetBox;

    const changed = changedBoxes(snapshotBoxes, resolved);
    if (changed.length > 0) {
      useDashboardStore.getState().updateWidgetLayouts(currentTabId, changed);
    }

    // Nothing changed for this widget (it is already at the edge): stay silent.
    if (!changed.some(b => b.id === currentWidget.id)) return;

    const title = currentWidget.title || 'Untitled Chart';
    if (isResize) {
      setAnnouncement(`${title} resized to ${myResolved.w} by ${myResolved.h}`);
    } else {
      // Spoken positions are 1-based; the grid itself is 0-based.
      setAnnouncement(`${title} moved to column ${myResolved.x + 1}, row ${myResolved.y + 1}`);
    }
  }, []);

  return {
    active,
    preview,
    onDragStart,
    onResizeStart,
    onKeyDown,
    announcement
  };
}
