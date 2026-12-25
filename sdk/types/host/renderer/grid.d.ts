import * as React$1 from 'react';
import { FieldInfo, CellEdit, RowDelete, PendingInsert, EditabilityContext } from '@shared/types/query.types';
import { DialectId } from '@shared/types/connection.types';
import { S as SelectionStats } from '../../chunks/tabs.types-B7_XyxD7.js';
import '../../chunks/core-CeT0ajQV.js';
import '@host/shared/dialects/queryExecution';
import '@shared/types/document.types';
import '@shared/types/planDiff.types';
import '@host/renderer/tabKinds';

/**
 * Pixel height of an embedded grid that fits up to `maxRows` rows:
 * `HEADER_HEIGHT + min(rowCount, maxRows) * ROW_HEIGHT + 2`.
 * Beyond `maxRows` (default 12) the grid scrolls inside.
 */
declare function heightFor(rowCount: number, maxRows?: number): number;

/** How a status reads: the colour its text takes. */
type GridTone = 'success' | 'warning' | 'error' | 'neutral';

/** Display-to-raw row index map (e.g. from local sort). Undefined means identity order `0..N-1`. */
type RowOrder = ArrayLike<number>;

interface CellPosition {
    rowIndex: number;
    colName: string;
    colIndex: number;
}
interface SelectionRange {
    start: CellPosition;
    end: CellPosition;
}

interface AbcGridProps {
    dialect?: DialectId;
    fields: FieldInfo[];
    rows: Record<string, unknown>[];
    /** Optional display-to-raw row index map (e.g. from local sort). When omitted, rows render in raw order. */
    rowOrder?: RowOrder;
    pendingEdits: CellEdit[];
    pendingDeletes: RowDelete[];
    pendingInserts: PendingInsert[];
    editabilityContext: EditabilityContext | null;
    onCellValueChanged: (rowIndex: number, colName: string, oldValue: unknown, newValue: unknown) => void;
    onPendingInsertCellChange: (insertId: string, orgName: string, value: unknown) => void;
    onCellContextMenu: (rowIndex: number, colName: string | null, selectedRowIndices: number[], event: React.MouseEvent, insertId?: string, selectedRanges?: SelectionRange[], colIndex?: number) => void;
    tableKey?: string | null;
    hasMore?: boolean;
    isLoadingMore?: boolean;
    onLoadMore?: () => void;
    sortConfig?: {
        column: string;
        direction: 'ASC' | 'DESC';
        type: 'local' | 'database';
    } | null;
    onHeaderMenuClick?: (colName: string, x: number, y: number) => void;
    onSelectionStatsChange?: (stats: SelectionStats | null) => void;
    searchQuery?: string;
    searchRegex?: RegExp;
    matchWholeWord?: boolean;
    activeMatch?: {
        rIdx: number;
        colIndex: number;
    };
    isRunning?: boolean;
    executionTimeMs?: number;
    onRefresh?: () => void;
    onVisualize?: () => void;
    activeAggregateType?: string;
    onAggregateTypeChange?: (type: 'Sum' | 'Avg' | 'Min' | 'Max' | 'Count' | 'Count Numbers' | 'Count Empty') => void;
    viewMode?: 'table' | 'json';
    onViewModeChange?: (mode: 'table' | 'json') => void;
    onRowHeaderDoubleClick?: (rowIndex: number) => void;
    onRowClick?: (rowIndex: number) => void;
    /** Every column of the result — `fields` only carries the visible ones. */
    allFields?: FieldInfo[];
    hiddenColumns?: Set<string>;
    onToggleColumn?: (colName: string) => void;
    onShowAllColumns?: () => void;
    onHideAllColumns?: () => void;
    /** Leading columns pinned to the left edge ("freeze up to this column"). */
    frozenColumnCount?: number;
    /** Leading rows pinned below the header ("freeze up to this row"). */
    frozenRowCount?: number;
    /** enum type name → its ordered values, so cell editing can offer a picker. */
    enumValuesByType?: Record<string, string[]>;
    /** What a NULL copies as, from the connection's export settings. */
    nullText?: string;
    /**
     * A key a row keeps for its life (its uid). With it the selection follows its rows when `rows` is rebuilt, which a
     * live list does on every update, instead of being cleared. Without it a new `rows` clears the selection.
     */
    rowKey?: (row: Record<string, unknown>, index: number) => string;
    /** A `link` column's cell was clicked: the display row and the column. */
    onLinkClick?: (rowIndex: number, colName: string) => void;
    /** Whether a `link` cell has something to open (a row may have no target); without it every link cell is a link. */
    linkable?: (rowIndex: number, colName: string) => boolean;
    /** The tone of a `status` column's text. */
    statusTone?: (value: string, colName: string) => GridTone;
    /** Embedded mode: no footer, no row-number gutter, no load more row, no insert row; caller gives height. */
    embedded?: boolean;
    /** In embedded mode, rows shown before the grid scrolls (default 12). */
    maxRows?: number;
    /** The display rows (indices into `rows`) that the selection covers changed. */
    onSelectedRowsChange?: (rowIndices: number[]) => void;
    /**
     * The caller has its own editor: a double click or Enter on a cell calls this and the grid opens none. Enter needs the
     * field's `isEditable`, as with the grid's own editors.
     */
    onEditCell?: (rowIndex: number, colName: string) => void;
    /** Header cell click handler. */
    onHeaderClick?: (colName: string) => void;
    /** Stretch the columns to fill the grid's width when they are narrower than it (they scroll when wider). */
    fillWidth?: boolean;
    /** Initial column widths before any user resize. */
    initialColumnWidths?: Record<string, number>;
}
interface AbcGridRef {
    scrollToCell: (rowIndex: number, colIndex: number) => void;
    cancelEditing: () => void;
}

declare const AbcGrid: React$1.ForwardRefExoticComponent<AbcGridProps & React$1.RefAttributes<AbcGridRef>>;

export { AbcGrid, heightFor };
export type { GridTone };
