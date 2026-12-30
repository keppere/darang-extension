import * as React$1 from 'react';
import { ReactNode } from 'react';
import { FieldInfo, CellEdit, RowDelete, PendingInsert, EditabilityContext } from '@shared/types/query.types';
import { DialectId } from '@shared/types/connection.types';
import { S as SelectionStats } from '../../chunks/tabs.types-D9MdsUk5.js';
import '../../chunks/core-DaT2Tqrl.js';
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
type GridTone = 'success' | 'warning' | 'error' | 'muted' | 'neutral';
/** A row's own button. */
interface GridRowAction {
    label: string;
    icon: ReactNode;
    onClick: () => void;
}
interface GridCellKinds {
    /** The dialect the rows come from: how a structured value is written as text. */
    dialect?: DialectId;
    /** An icon in front of a plain text cell. */
    cellIcon?: (rowIndex: number, colName: string) => ReactNode;
    /** The number a display row shows in the gutter. */
    rowNumber?: (rowIndex: number) => number;
    /** Whether a data row is new and not saved yet. */
    isNewRow?: (rowIndex: number) => boolean;
    /** The button of a data row, or of the pending insert `insertId` (its `rowIndex` is -1). */
    rowAction?: (rowIndex: number, insertId?: string) => GridRowAction | null;
    /** A `link` cell was clicked: the display row and the column. */
    onLinkClick?: (rowIndex: number, colName: string) => void;
    /** Whether a `link` cell has something to open; without it every link cell is a link. */
    linkable?: (rowIndex: number, colName: string) => boolean;
    /** The tone of a `status` cell's text. Without it a status is plain text. */
    statusTone?: (value: string, colName: string) => GridTone;
    /** Whether the grid is in embedded mode (every text cell carries its full text as tooltip). */
    embedded?: boolean;
}

/** What a cell is edited as. */
interface GridCellText {
    text: string;
    /** The type named beside the column in the large editor. */
    type?: string;
    /** `code` is text with a syntax of its own, which the large editor colours and can format. */
    language?: 'text' | 'code';
    /** The only texts there are: a list to pick from takes the place of the text box. */
    choices?: readonly string[];
    /** The text can be read and copied, and not changed. */
    isReadOnly?: boolean;
}
/**
 * The caller's own reading and writing of cells, for values the grid's SQL editors would misread. Its texts are edited in the
 * cell, over several lines where they have them.
 */
interface GridTextEditor {
    /** Null opens nothing: the caller has said why. */
    open: (rowIndex: number, colName: string) => GridCellText | null;
    /** Gives the reason when the text is refused: the editor then stays open and shows it. Not called for an unchanged text. */
    commit: (rowIndex: number, colName: string, text: string) => string | undefined;
    /** Lays out a `code` text; throws when it cannot be read. */
    format?: (text: string) => string;
}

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
    /** The row numbers, also in embedded mode. */
    showsRowNumbers?: boolean;
    /** In embedded mode, rows shown before the grid scrolls (default 12). */
    maxRows?: number;
    /** The display rows (indices into `rows`) that the selection covers changed. A selected column covers every row. */
    onSelectedRowsChange?: (rowIndices: number[], isColumnSelection: boolean) => void;
    /**
     * The caller has its own editor: a double click or Enter on a cell calls this and the grid opens none. Enter needs the
     * field's `isEditable`, as with the grid's own editors.
     */
    onEditCell?: (rowIndex: number, colName: string) => void;
    /** Reads and writes the cells as texts of the caller's own, edited in the cell in place of the grid's SQL editors. Keep it stable. */
    textEditor?: GridTextEditor;
    /** Whether a row is new and not saved yet: it is drawn like a pending insert. Keep it stable: the rows are memoised. */
    isNewRow?: GridCellKinds['isNewRow'];
    /** Header cell click handler. */
    onHeaderClick?: (colName: string) => void;
    /** Stretch the columns to fill the grid's width when they are narrower than it (they scroll when wider). */
    fillWidth?: boolean;
    /** Leaves out the type under each column's name, where the types only say how a cell is drawn. */
    hideColumnTypes?: boolean;
    /** Leaves out the footer, where the caller has a bar of its own under the grid. */
    hideFooter?: boolean;
    /** The footer's count, when "N rows" does not say it (a list that is only partly loaded). */
    footerText?: string;
    /** Buttons at the right end of the footer. */
    footerActions?: ReactNode;
    /** The tooltip of the footer's refresh button (default "Rerun Query"). */
    refreshTitle?: string;
    /** A row's number in the gutter (default: counted from 1), for rows that have one of their own. Keep it stable: the rows are memoised. */
    rowNumber?: GridCellKinds['rowNumber'];
    /** An icon in front of a plain text cell. Keep it stable: the cells are memoised. */
    cellIcon?: GridCellKinds['cellIcon'];
    /** A button at the right end of a row, shown while the pointer is over it. Keep it stable: the rows are memoised. */
    rowAction?: GridCellKinds['rowAction'];
    /** A last row that adds one. */
    addRow?: {
        label: string;
        onClick: () => void;
    };
    /** Initial column widths before any user resize. */
    initialColumnWidths?: Record<string, number>;
}
interface AbcGridRef {
    scrollToCell: (rowIndex: number, colIndex: number) => void;
    /** Puts the keyboard in the grid: on the cell it was on, or on the first one. */
    focus: () => void;
    cancelEditing: () => void;
}

declare const AbcGrid: React$1.ForwardRefExoticComponent<AbcGridProps & React$1.RefAttributes<AbcGridRef>>;

export { AbcGrid, heightFor };
export type { AbcGridRef, GridCellText, GridTextEditor, GridTone };
