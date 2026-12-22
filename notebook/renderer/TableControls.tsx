import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  GripHorizontal,
  GripVertical,
  MoreHorizontal,
  PanelTop,
  Plus,
  Trash2
} from 'lucide-react';
import { Button, ContextMenu, type MenuItem } from '@host/renderer/ui';
import {
  executeTableAction,
  getEdgeCellPos,
  resolveActiveTableTarget,
  resolveTableTarget,
  type TableActionKind,
  type TableTarget
} from '@ext/notebook/renderer/tableActions';
import { log as rootLog } from '@host/renderer/log';
import { bestEffortSync } from '@shared/utils/async';

const log = rootLog.child('table-controls');

type TableMenuKind = 'row' | 'col' | 'table';

interface TableMenuState {
  kind: TableMenuKind;
  x: number;
  y: number;
  cellPos: number;
  isHeaderRow: boolean;
}

interface TableOverlayLayout {
  visibleLeft: number;
  visibleRight: number;
  visibleWidth: number;
  tableTop: number;
  tableBottom: number;
  /** Bottom of the scroll wrapper, below its horizontal scrollbar when one is shown. */
  wrapperBottom: number;
  tableHeight: number;
  rowCenterY: number;
  colCenterX: number;
  showColHandle: boolean;
}

function findTableElements(
  editor: Editor,
  target: TableTarget
): { wrapperEl: HTMLElement; tableEl: HTMLElement; cellEl: HTMLElement } | null {
  const tableDom = bestEffortSync(
    () => editor.view.nodeDOM(target.tablePos),
    'Resolve table DOM node',
    log
  );
  const cellDom = bestEffortSync(
    () => editor.view.nodeDOM(target.cellPos),
    'Resolve table cell DOM node',
    log
  );
  if (!(tableDom instanceof HTMLElement) || !(cellDom instanceof HTMLElement)) {
    return null;
  }
  const wrapperEl = tableDom.classList.contains('tableWrapper')
    ? tableDom
    : (tableDom.closest<HTMLElement>('.tableWrapper') ?? tableDom);
  const tableEl =
    wrapperEl.tagName === 'TABLE' ? wrapperEl : wrapperEl.querySelector<HTMLElement>('table');
  if (!tableEl) return null;
  return { wrapperEl, tableEl, cellEl: cellDom };
}

/** Reach of the controls drawn around a table: menu button above, "+" bars below and right. */
const TABLE_CONTROL_REACH_PX = 24;

function isPointerNearTable(editor: Editor, cellPos: number, e: MouseEvent): boolean {
  const target = resolveTableTarget(editor.state.doc, cellPos);
  const els = target ? findTableElements(editor, target) : null;
  if (!els) return false;
  const rect = els.wrapperEl.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return (
    e.clientX >= rect.left - TABLE_CONTROL_REACH_PX &&
    e.clientX <= rect.right + TABLE_CONTROL_REACH_PX &&
    e.clientY >= rect.top - TABLE_CONTROL_REACH_PX &&
    e.clientY <= rect.bottom + TABLE_CONTROL_REACH_PX
  );
}

function computeTableOverlayLayout(
  overlayEl: HTMLElement,
  editor: Editor,
  target: TableTarget
): TableOverlayLayout | null {
  const els = findTableElements(editor, target);
  if (!els) return null;

  const overlayRect = overlayEl.getBoundingClientRect();
  const wrapperRect = els.wrapperEl.getBoundingClientRect();
  const tableRect = els.tableEl.getBoundingClientRect();
  const cellRect = els.cellEl.getBoundingClientRect();

  const visibleLeft = wrapperRect.left - overlayRect.left;
  const rawRight =
    wrapperRect.width > 0 && tableRect.width > 0
      ? Math.min(wrapperRect.right, tableRect.right)
      : wrapperRect.right;
  const visibleRight = rawRight - overlayRect.left;
  const visibleWidth = Math.max(0, visibleRight - visibleLeft);
  const tableTop = tableRect.top - overlayRect.top;
  const tableBottom = tableRect.bottom - overlayRect.top;
  const tableHeight = Math.max(0, tableRect.height);
  const wrapperBottom = Math.max(tableBottom, wrapperRect.bottom - overlayRect.top);
  const rowCenterY = cellRect.top + cellRect.height / 2 - overlayRect.top;
  const colCenterX = cellRect.left + cellRect.width / 2 - overlayRect.left;

  const hasMeasuredWidth = wrapperRect.width > 0 && cellRect.width > 0;
  const showColHandle =
    !hasMeasuredWidth ||
    (cellRect.right > wrapperRect.left + 8 && cellRect.left < wrapperRect.right - 8);
  const clampedColCenterX =
    visibleWidth > 24
      ? Math.max(visibleLeft + 12, Math.min(colCenterX, visibleRight - 12))
      : visibleLeft + visibleWidth / 2;

  return {
    visibleLeft,
    visibleRight,
    visibleWidth,
    tableTop,
    tableBottom,
    wrapperBottom,
    tableHeight,
    rowCenterY,
    colCenterX: clampedColCenterX,
    showColHandle
  };
}

function buildMenuItems(
  kind: TableMenuKind,
  isHeaderRow: boolean,
  onAction: (action: TableActionKind) => void
): MenuItem[] {
  const rowItems: MenuItem[] = [
    {
      label: 'Insert row above',
      icon: <ArrowUp size={13} />,
      onClick: () => onAction('addRowAbove')
    },
    {
      label: 'Insert row below',
      icon: <ArrowDown size={13} />,
      onClick: () => onAction('addRowBelow')
    }
  ];

  const colItems: MenuItem[] = [
    {
      label: 'Insert column left',
      icon: <ArrowLeft size={13} />,
      onClick: () => onAction('addColumnLeft')
    },
    {
      label: 'Insert column right',
      icon: <ArrowRight size={13} />,
      onClick: () => onAction('addColumnRight')
    }
  ];

  const headerToggleItem: MenuItem = {
    label: 'Header row',
    icon: isHeaderRow ? <Check size={13} /> : <PanelTop size={13} />,
    onClick: () => onAction('toggleHeaderRow')
  };

  if (kind === 'row') {
    return [
      ...rowItems,
      { divider: true },
      headerToggleItem,
      { divider: true },
      {
        label: 'Delete row',
        icon: <Trash2 size={13} />,
        danger: true,
        onClick: () => onAction('deleteRow')
      },
      {
        label: 'Delete table',
        icon: <Trash2 size={13} />,
        danger: true,
        onClick: () => onAction('deleteTable')
      }
    ];
  }

  if (kind === 'col') {
    return [
      ...colItems,
      { divider: true },
      {
        label: 'Delete column',
        icon: <Trash2 size={13} />,
        danger: true,
        onClick: () => onAction('deleteColumn')
      },
      {
        label: 'Delete table',
        icon: <Trash2 size={13} />,
        danger: true,
        onClick: () => onAction('deleteTable')
      }
    ];
  }

  return [
    ...rowItems,
    ...colItems,
    { divider: true },
    headerToggleItem,
    { divider: true },
    {
      label: 'Delete row',
      icon: <Trash2 size={13} />,
      danger: true,
      onClick: () => onAction('deleteRow')
    },
    {
      label: 'Delete column',
      icon: <Trash2 size={13} />,
      danger: true,
      onClick: () => onAction('deleteColumn')
    },
    {
      label: 'Delete table',
      icon: <Trash2 size={13} />,
      danger: true,
      onClick: () => onAction('deleteTable')
    }
  ];
}

interface TableControlButtonsProps {
  layout: TableOverlayLayout;
  menuKind: TableMenuKind | null;
  onOpenMenu: (kind: TableMenuKind, anchorEl: HTMLElement) => void;
  onEdgeInsert: (edge: 'lastRow' | 'lastCol', action: TableActionKind) => void;
}

function TableControlButtons({
  layout,
  menuKind,
  onOpenMenu,
  onEdgeInsert
}: TableControlButtonsProps) {
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="notebook-table-menu-btn"
        aria-label="Table options"
        aria-haspopup="menu"
        aria-expanded={menuKind === 'table'}
        title="Table options (Alt+Shift+T)"
        className="notebook-table-menu-btn"
        style={{
          top: `${layout.tableTop - 22}px`,
          left: `${Math.max(layout.visibleLeft, layout.visibleRight - 26)}px`
        }}
        onMouseDown={e => e.preventDefault()}
        onClick={e => onOpenMenu('table', e.currentTarget)}
      >
        <MoreHorizontal size={13} />
      </Button>

      {layout.showColHandle && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="notebook-table-col-handle"
          aria-label="Column options"
          aria-haspopup="menu"
          aria-expanded={menuKind === 'col'}
          title="Column options"
          className="notebook-table-handle notebook-table-col-handle"
          style={{
            top: `${layout.tableTop - 5}px`,
            left: `${layout.colCenterX - 11}px`
          }}
          onMouseDown={e => e.preventDefault()}
          onClick={e => onOpenMenu('col', e.currentTarget)}
        >
          <GripHorizontal size={11} />
        </Button>
      )}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="notebook-table-row-handle"
        aria-label="Row options"
        aria-haspopup="menu"
        aria-expanded={menuKind === 'row'}
        title="Row options"
        className="notebook-table-handle notebook-table-row-handle"
        style={{
          top: `${layout.rowCenterY - 10}px`,
          left: `${layout.visibleLeft - 7}px`
        }}
        onMouseDown={e => e.preventDefault()}
        onClick={e => onOpenMenu('row', e.currentTarget)}
      >
        <GripVertical size={11} />
      </Button>

      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="notebook-table-add-row"
        aria-label="Insert row below"
        title="Insert row below"
        className="notebook-table-add-bar notebook-table-add-row"
        style={{
          top: `${layout.wrapperBottom + 3}px`,
          left: `${layout.visibleLeft}px`,
          width: `${Math.max(24, layout.visibleWidth)}px`
        }}
        onMouseDown={e => e.preventDefault()}
        onClick={() => onEdgeInsert('lastRow', 'addRowBelow')}
      >
        <Plus size={11} />
      </Button>

      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="notebook-table-add-col"
        aria-label="Insert column right"
        title="Insert column right"
        className="notebook-table-add-bar notebook-table-add-col"
        style={{
          top: `${layout.tableTop}px`,
          left: `${layout.visibleRight + 3}px`,
          height: `${Math.max(24, layout.tableHeight)}px`
        }}
        onMouseDown={e => e.preventDefault()}
        onClick={() => onEdgeInsert('lastCol', 'addColumnRight')}
      >
        <Plus size={11} />
      </Button>
    </>
  );
}

interface UseTableControlsSyncParams {
  editor: Editor;
  scrollerEl: HTMLElement | null;
  overlayRef: React.RefObject<HTMLDivElement | null>;
  hoveredCellPosRef: React.RefObject<number | null>;
  menuStateRef: React.RefObject<TableMenuState | null>;
  onCaretTick: () => void;
  onUpdateHoveredCellPos: (next: number | null) => void;
  onUpdateMenuState: (next: TableMenuState | null) => void;
  onRecomputeLayout: () => void;
}

function useTableControlsSync({
  editor,
  scrollerEl,
  overlayRef,
  hoveredCellPosRef,
  menuStateRef,
  onCaretTick,
  onUpdateHoveredCellPos,
  onUpdateMenuState,
  onRecomputeLayout
}: UseTableControlsSyncParams) {
  useEffect(() => {
    const handleEditorChange = () => {
      onCaretTick();
      if (menuStateRef.current) {
        const stillValid = resolveTableTarget(editor.state.doc, menuStateRef.current.cellPos);
        if (!stillValid) {
          onUpdateMenuState(null);
        }
      }
      onRecomputeLayout();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
      if (e.key.toLowerCase() !== 't') return;
      const target = resolveActiveTableTarget(editor);
      if (!target) return;

      e.preventDefault();
      e.stopPropagation();

      const cellDom = bestEffortSync(
        () => editor.view.nodeDOM(target.cellPos),
        'Resolve active cell DOM for table shortcut',
        log
      );
      const rect =
        cellDom instanceof HTMLElement
          ? cellDom.getBoundingClientRect()
          : editor.view.dom.getBoundingClientRect();

      onUpdateMenuState({
        kind: 'table',
        x: Math.max(8, rect.left),
        y: Math.max(8, rect.top + 24),
        cellPos: target.cellPos + 1,
        isHeaderRow: target.isHeaderRow
      });
    };

    editor.on('selectionUpdate', handleEditorChange);
    editor.on('transaction', handleEditorChange);
    const dom = editor.view.dom;
    dom.addEventListener('keydown', handleKeyDown);

    return () => {
      editor.off('selectionUpdate', handleEditorChange);
      editor.off('transaction', handleEditorChange);
      dom.removeEventListener('keydown', handleKeyDown);
    };
  }, [editor, menuStateRef, onCaretTick, onRecomputeLayout, onUpdateMenuState]);

  useEffect(() => {
    const hostEl = overlayRef.current?.parentElement;
    if (!hostEl) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (menuStateRef.current) return;
      const eventTarget = e.target;
      if (!(eventTarget instanceof Element)) return;
      if (eventTarget.closest('[data-notebook-table-control="true"]')) return;

      const cellEl = eventTarget.closest('td, th');
      if (cellEl && editor.view.dom.contains(cellEl)) {
        const pos = bestEffortSync(
          () => editor.view.posAtDOM(cellEl, 0),
          'Resolve hovered table cell',
          log
        );
        if (pos !== undefined) {
          const resolved = resolveTableTarget(editor.state.doc, pos);
          if (resolved) {
            onUpdateHoveredCellPos(resolved.cellPos + 1);
            onRecomputeLayout();
            return;
          }
        }
      }

      clearHoverUnlessNear(e);
    };

    // Keeps the controls up while the pointer crosses the gap between a table and its buttons.
    const clearHoverUnlessNear = (e: MouseEvent) => {
      const hovered = hoveredCellPosRef.current;
      if (hovered === null || isPointerNearTable(editor, hovered, e)) return;
      onUpdateHoveredCellPos(null);
      onRecomputeLayout();
    };

    const handleMouseLeave = (e: MouseEvent) => {
      if (menuStateRef.current) return;
      clearHoverUnlessNear(e);
    };

    const handleScrollOrResize = () => onRecomputeLayout();

    hostEl.addEventListener('mousemove', handleMouseMove);
    hostEl.addEventListener('mouseleave', handleMouseLeave);
    hostEl.addEventListener('scroll', handleScrollOrResize, true);
    scrollerEl?.addEventListener('scroll', handleScrollOrResize);
    window.addEventListener('resize', handleScrollOrResize);

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleScrollOrResize) : null;
    observer?.observe(hostEl);
    if (scrollerEl) observer?.observe(scrollerEl);

    return () => {
      hostEl.removeEventListener('mousemove', handleMouseMove);
      hostEl.removeEventListener('mouseleave', handleMouseLeave);
      hostEl.removeEventListener('scroll', handleScrollOrResize, true);
      scrollerEl?.removeEventListener('scroll', handleScrollOrResize);
      window.removeEventListener('resize', handleScrollOrResize);
      observer?.disconnect();
    };
  }, [
    editor,
    scrollerEl,
    overlayRef,
    hoveredCellPosRef,
    menuStateRef,
    onRecomputeLayout,
    onUpdateHoveredCellPos
  ]);
}

export interface TableControlsProps {
  editor: Editor | null;
  scrollerEl?: HTMLElement | null;
}

export function TableControls({ editor, scrollerEl = null }: TableControlsProps) {
  if (!editor) return null;
  return <TableControlsInner editor={editor} scrollerEl={scrollerEl} />;
}

function TableControlsInner({
  editor,
  scrollerEl
}: {
  editor: Editor;
  scrollerEl: HTMLElement | null;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const hoveredCellPosRef = useRef<number | null>(null);
  const menuStateRef = useRef<TableMenuState | null>(null);
  const shouldRefocusEditorRef = useRef(false);

  const [hoveredCellPos, setHoveredCellPos] = useState<number | null>(null);
  const [caretRevision, setCaretRevision] = useState(0);
  const [menuState, setMenuState] = useState<TableMenuState | null>(null);
  const [layout, setLayout] = useState<TableOverlayLayout | null>(null);

  const updateHoveredCellPos = useCallback((next: number | null) => {
    if (hoveredCellPosRef.current === next) return;
    hoveredCellPosRef.current = next;
    setHoveredCellPos(next);
  }, []);

  const updateMenuState = useCallback((next: TableMenuState | null) => {
    menuStateRef.current = next;
    setMenuState(next);
  }, []);

  const bumpCaretTick = useCallback(() => setCaretRevision(v => v + 1), []);

  const resolveCurrentTarget = useCallback((): TableTarget | null => {
    if (editor.isDestroyed || !editor.isEditable) return null;
    if (menuStateRef.current) {
      const locked = resolveTableTarget(editor.state.doc, menuStateRef.current.cellPos);
      if (locked) return locked;
    }
    if (hoveredCellPosRef.current !== null) {
      const hovered = resolveTableTarget(editor.state.doc, hoveredCellPosRef.current);
      if (hovered) return hovered;
    }
    return resolveActiveTableTarget(editor);
  }, [editor]);

  const recomputeLayout = useCallback(() => {
    const overlayEl = overlayRef.current;
    if (!overlayEl || editor.isDestroyed || !editor.isEditable) {
      setLayout(null);
      return;
    }
    const target = resolveCurrentTarget();
    if (!target) {
      setLayout(null);
      return;
    }
    setLayout(computeTableOverlayLayout(overlayEl, editor, target));
  }, [editor, resolveCurrentTarget]);

  useTableControlsSync({
    editor,
    scrollerEl,
    overlayRef,
    hoveredCellPosRef,
    menuStateRef,
    onCaretTick: bumpCaretTick,
    onUpdateHoveredCellPos: updateHoveredCellPos,
    onUpdateMenuState: updateMenuState,
    onRecomputeLayout: recomputeLayout
  });

  const activeTarget = (() => {
    void hoveredCellPos;
    void caretRevision;
    if (editor.isDestroyed || !editor.isEditable) return null;
    if (menuState) {
      const locked = resolveTableTarget(editor.state.doc, menuState.cellPos);
      if (locked) return locked;
    }
    if (hoveredCellPos !== null) {
      const hovered = resolveTableTarget(editor.state.doc, hoveredCellPos);
      if (hovered) return hovered;
    }
    return resolveActiveTableTarget(editor);
  })();

  const openMenuFor = (kind: TableMenuKind, anchorEl: HTMLElement) => {
    if (!activeTarget) return;
    const rect = anchorEl.getBoundingClientRect();
    updateMenuState({
      kind,
      x: kind === 'row' ? rect.right + 4 : rect.left,
      y: kind === 'row' ? rect.top : rect.bottom + 4,
      cellPos: activeTarget.cellPos + 1,
      isHeaderRow: activeTarget.isHeaderRow
    });
  };

  const handleCloseMenu = (reason?: string) => {
    shouldRefocusEditorRef.current = true;
    updateMenuState(null);
    if (reason === 'item-press') {
      updateHoveredCellPos(null);
    }
  };

  useEffect(() => {
    if (menuState !== null || !shouldRefocusEditorRef.current) return;
    shouldRefocusEditorRef.current = false;
    if (!editor.isDestroyed && document.activeElement !== editor.view.dom) {
      editor.view.focus();
    }
    requestAnimationFrame(() => {
      if (!editor.isDestroyed && document.activeElement !== editor.view.dom) {
        editor.view.focus();
      }
    });
  }, [editor, menuState]);

  const runEdgeInsert = (edge: 'lastRow' | 'lastCol', action: TableActionKind) => {
    if (!activeTarget) return;
    const edgePos = getEdgeCellPos(editor.state.doc, activeTarget.tablePos, edge);
    if (edgePos === null) return;
    executeTableAction(editor, action, { cellPos: edgePos, selectionScope: 'never' });
  };

  const showControls = Boolean(activeTarget && layout);

  return (
    <div
      ref={overlayRef}
      className="notebook-table-controls-layer"
      data-notebook-table-control="true"
    >
      {showControls && activeTarget && layout && (
        <TableControlButtons
          layout={layout}
          menuKind={menuState?.kind ?? null}
          onOpenMenu={openMenuFor}
          onEdgeInsert={runEdgeInsert}
        />
      )}

      {menuState && (
        <ContextMenu
          x={menuState.x}
          y={menuState.y}
          items={buildMenuItems(menuState.kind, menuState.isHeaderRow, action => {
            executeTableAction(editor, action, {
              cellPos: menuState.cellPos,
              selectionScope: menuState.kind === 'table' ? 'always' : 'ifInside'
            });
          })}
          finalFocus={false}
          onClose={handleCloseMenu}
        />
      )}
    </div>
  );
}
