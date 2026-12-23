import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AbcGrid, heightFor, type GridTone } from '@host/renderer/grid';
import type { CellEdit, EditabilityContext, FieldInfo, RowDelete } from '@shared/types/query.types';
import type { EditControl } from '../overview/types';
import { displayOrder, type SortConfig } from '../listRows';
import { kubeStatusTone } from '../statusTone';
import { openKubeLink } from '../openKubeObject';
import type { KubeLinkTarget } from '../columns';

/** One column of a {@link KubeGrid}. */
export interface KubeGridColumn {
  /** The header, and the key of the cell in each row. */
  name: string;
  /** How the column is drawn and sorted; `age` cells hold an ISO timestamp the grid counts. Default `text`. */
  kind?: 'text' | 'number' | 'link' | 'status' | 'age';
  /** Starting width in pixels; without it the column is as wide as what it holds. */
  width?: number;
}

/** The name of the column that carries a row's id in a grid that can be edited; it is never drawn (`FieldInfo.hidden`). */
export const CRUD_ROW = '__row';
const CRUD_TABLE = 'items';

/**
 * What turns a `KubeGrid` into one whose rows can be edited, added and removed, using `AbcGrid`'s own editing: the cells it highlights as
 * changed, the rows it strikes through as deleted, the editors it opens on a double click. `KubeGrid` knows only the protocol; what a
 * change means (a list or a map in the page's draft) is the caller's, and each row of `rows` carries its id under {@link CRUD_ROW}.
 */
export interface KubeGridCrud {
  /** How each editable column is edited; a column that is not listed is read-only. */
  controls: Record<string, EditControl | undefined>;
  /** The cells that differ from what the cluster has, by row id: they are drawn as changed. */
  changed: ReadonlyMap<string, ReadonlySet<string>>;
  /** Rows that are deleted but still shown, struck through. */
  deleted: ReadonlySet<string>;
  /** A cell was edited in the grid: the typed text (or 1/0 from a checkbox, or null when cleared). */
  onCellEdit: (rowId: string, column: string, value: unknown) => void;
  /** A right click on a row: the rows it applies to (the selection when the row is in it), and the event. */
  onRowMenu?: (rowIds: string[], event: React.MouseEvent) => void;
  /** The selection changed, as row ids. */
  onSelectedRows?: (rowIds: string[]) => void;
}

export interface KubeGridProps {
  /** Turns on editing; see {@link KubeGridCrud}. */
  crud?: KubeGridCrud;
  columns: KubeGridColumn[];
  /** One record per line, keyed by column name. */
  rows: Array<Record<string, unknown>>;
  /** Index-aligned with `rows`: for each `link` column, the object a click opens. */
  links?: Array<Record<string, KubeLinkTarget | undefined> | undefined>;
  /** A key a row keeps for its life, so the selection follows its row when the rows are rebuilt. */
  rowKey?: (row: Record<string, unknown>, index: number) => string;
  /** Colour of a `status` cell's text; defaults to `kubeStatusTone`. */
  statusTone?: (value: string, column: string) => GridTone;
  /** What is shown when there are no rows. */
  emptyText?: string;
  /** Rows shown before the grid scrolls (default 12). */
  maxRows?: number;
  /** The cluster the links open in. */
  clusterId: string;
  /** The namespace a link without one is read in (the page the grid is on). */
  namespace?: string;
  /** Optional interceptor for link clicks. */
  onLinkClick?: (target: KubeLinkTarget) => void;
}

/** Room for a horizontal scrollbar, in pixels. */
const SCROLLBAR = 12;
const NO_PENDING: [] = [];
const NOOP = () => undefined;

/** The grid's key for a row: the JSON of its primary key (`getRowKey` in the grid builds the same text). */
const pkKey = (rowId: string): string => JSON.stringify({ [CRUD_ROW]: rowId });

/** The column type the grid's editor is chosen by: a checkbox for a bool, a select for an enum, numbers right-aligned. */
function typeFor(control: EditControl, column: string): string {
  switch (control.type) {
    case 'bool':
      return 'BOOLEAN';
    case 'int':
    case 'duration':
      return 'INTEGER';
    case 'enum':
      return `KUBE_ENUM_${column.toUpperCase()}`;
    default:
      return 'VARCHAR';
  }
}

/**
 * A table in an object page or a tool page: an embedded AbcGrid (no footer, no row numbers, a height that follows its rows up to
 * `maxRows`). This is its contract.
 */
export function KubeGrid({
  columns,
  rows,
  links,
  rowKey,
  statusTone,
  emptyText,
  maxRows = 12,
  clusterId,
  namespace,
  onLinkClick,
  crud
}: KubeGridProps) {
  const [sort, setSort] = useState<SortConfig>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxWidth, setBoxWidth] = useState(0);
  const hasRows = rows.length > 0;

  const controls = crud?.controls;
  const fields: FieldInfo[] = useMemo(() => {
    const made: FieldInfo[] = columns.map(c => {
      const control = controls?.[c.name];
      return {
        name: c.name,
        type: control ? typeFor(control, c.name) : c.kind === 'number' ? 'INTEGER' : 'VARCHAR',
        nullable: true,
        cellKind: c.kind === 'link' || c.kind === 'status' || c.kind === 'age' ? c.kind : undefined,
        isEditable: !!control,
        ...(controls ? { orgTable: CRUD_TABLE, orgName: c.name } : {})
      };
    });
    // The grid finds a row's edits by its primary key: here the row's id, in a column that is not drawn.
    if (controls) {
      made.push({
        name: CRUD_ROW,
        type: 'VARCHAR',
        nullable: false,
        orgTable: CRUD_TABLE,
        orgName: CRUD_ROW,
        isPrimaryKey: true,
        isEditable: false,
        hidden: true
      });
    }
    return made;
  }, [columns, controls]);
  const enumValuesByType = useMemo(() => {
    const byType: Record<string, string[]> = {};
    for (const [name, control] of Object.entries(controls ?? {})) {
      if (control?.type === 'enum') byType[typeFor(control, name)] = control.options;
    }
    return byType;
  }, [controls]);
  const editabilityContext = useMemo<EditabilityContext | null>(
    () =>
      controls
        ? {
            canEdit: true,
            canInsert: false,
            isJoinQuery: false,
            tables: { [CRUD_TABLE]: { database: '', pkColumns: [CRUD_ROW], pkInResult: true } }
          }
        : null,
    [controls]
  );

  const initialColumnWidths = useMemo(() => {
    const widths: Record<string, number> = {};
    for (const col of columns) {
      if (col.width !== undefined) {
        widths[col.name] = col.width;
        continue;
      }
      let longest = col.name.length;
      for (const row of rows.slice(0, 200)) {
        const val = row[col.name];
        if (val !== null && val !== undefined) {
          longest = Math.max(longest, String(val).length);
        }
      }
      widths[col.name] = Math.min(360, Math.max(100, longest * 8 + 28));
    }
    return widths;
  }, [columns, rows]);

  // A row keeps its identity through a rebuild of `rows` (a watch update) while its cells say the same, so a selection stays on it.
  const effectiveRowKey = useMemo(
    () =>
      // An editable grid is keyed by the id its rows carry: it is what the grid's primary key reads.
      (crud ? (row: Record<string, unknown>) => String(row[CRUD_ROW]) : rowKey) ??
      ((row: Record<string, unknown>) =>
        columns.map(c => String(row[c.name] ?? '')).join('\u0000')),
    [rowKey, columns, crud]
  );

  // Columns wider than the box give the grid a horizontal scrollbar, which takes room from the last row: leave it.
  useEffect(() => {
    const el = boxRef.current;
    if (!el || !hasRows) return;
    setBoxWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setBoxWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasRows]);
  const columnsWidth = useMemo(
    () => Object.values(initialColumnWidths).reduce((sum, w) => sum + w, 0),
    [initialColumnWidths]
  );

  const gridData = useMemo(() => ({ fields, rows }), [fields, rows]);
  const order = useMemo(() => displayOrder(gridData, '', sort), [gridData, sort]);
  const sortedRows = useMemo(() => order.map(i => rows[i]), [rows, order]);

  // The grid's own editing state, read off the page's draft: a changed cell is a pending edit, a removed row a pending delete.
  const pendingEdits = useMemo<CellEdit[]>(() => {
    if (!crud) return NO_PENDING;
    const edits: CellEdit[] = [];
    for (const [rowId, cols] of crud.changed) {
      for (const field of cols) {
        edits.push({
          rowKey: pkKey(rowId),
          field,
          orgName: field,
          orgTable: CRUD_TABLE,
          database: '',
          pkValues: { [CRUD_ROW]: rowId },
          originalValue: null,
          newValue: null
        });
      }
    }
    return edits;
  }, [crud]);
  const pendingDeletes = useMemo<RowDelete[]>(
    () =>
      crud
        ? [...crud.deleted].map(rowId => ({
            rowKey: pkKey(rowId),
            orgTable: CRUD_TABLE,
            database: '',
            pkValues: { [CRUD_ROW]: rowId }
          }))
        : NO_PENDING,
    [crud]
  );
  const idsOf = useCallback(
    (displayIndices: number[]) =>
      Array.from(
        new Set(
          displayIndices
            .map(i => String(sortedRows[i]?.[CRUD_ROW]))
            .filter(id => id !== 'undefined')
        )
      ),
    [sortedRows]
  );
  const handleCellValueChanged = useCallback(
    (displayIndex: number, colName: string, _old: unknown, value: unknown) => {
      const id = sortedRows[displayIndex]?.[CRUD_ROW];
      if (crud && id !== undefined) crud.onCellEdit(String(id), colName, value);
    },
    [crud, sortedRows]
  );
  const handleCellContextMenu = useCallback(
    (displayIndex: number, _col: string | null, selected: number[], event: React.MouseEvent) => {
      if (!crud?.onRowMenu) return;
      event.preventDefault();
      crud.onRowMenu(idsOf(selected.includes(displayIndex) ? selected : [displayIndex]), event);
    },
    [crud, idsOf]
  );
  const handleSelectedRows = useCallback(
    (displayIndices: number[]) => crud?.onSelectedRows?.(idsOf(displayIndices)),
    [crud, idsOf]
  );

  const handleHeaderClick = useCallback((colName: string) => {
    setSort(s =>
      s?.column !== colName
        ? { column: colName, direction: 'ASC' }
        : s.direction === 'ASC'
          ? { column: colName, direction: 'DESC' }
          : null
    );
  }, []);

  const linkTarget = useCallback(
    (displayIndex: number, colName: string) => links?.[order[displayIndex]]?.[colName],
    [links, order]
  );

  const handleLinkClick = useCallback(
    (displayIndex: number, colName: string) => {
      const target = linkTarget(displayIndex, colName);
      if (target) {
        if (onLinkClick) {
          onLinkClick(target);
        } else {
          openKubeLink(clusterId, target, namespace);
        }
      }
    },
    [linkTarget, onLinkClick, clusterId, namespace]
  );

  const linkable = useCallback(
    (displayIndex: number, colName: string) => !!linkTarget(displayIndex, colName),
    [linkTarget]
  );

  if (rows.length === 0) {
    return <div className="text-text-muted p-3 text-xs italic">{emptyText ?? 'No items'}</div>;
  }

  const gridHeight =
    heightFor(rows.length, maxRows) + (boxWidth > 0 && columnsWidth > boxWidth ? SCROLLBAR : 0);

  return (
    <div
      ref={boxRef}
      className="border-border overflow-hidden rounded border"
      style={{ height: gridHeight }}
    >
      <AbcGrid
        embedded
        fillWidth
        maxRows={maxRows}
        fields={fields}
        rows={sortedRows}
        pendingEdits={pendingEdits}
        pendingDeletes={pendingDeletes}
        pendingInserts={NO_PENDING}
        editabilityContext={editabilityContext}
        enumValuesByType={enumValuesByType}
        onCellValueChanged={crud ? handleCellValueChanged : NOOP}
        onPendingInsertCellChange={NOOP}
        onCellContextMenu={crud ? handleCellContextMenu : NOOP}
        onSelectedRowsChange={crud ? handleSelectedRows : undefined}
        sortConfig={sort ? { ...sort, type: 'local' } : null}
        onHeaderClick={handleHeaderClick}
        onHeaderMenuClick={handleHeaderClick}
        onLinkClick={handleLinkClick}
        linkable={linkable}
        statusTone={statusTone ?? kubeStatusTone}
        rowKey={effectiveRowKey}
        initialColumnWidths={initialColumnWidths}
      />
    </div>
  );
}
