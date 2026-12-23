/** The columns hidden in the grid `gridKey` (kept across restarts). */
declare function useHiddenColumns(gridKey: string): readonly string[] | undefined;
declare function setHiddenColumns(gridKey: string, columns: string[]): void;
/** The widths saved for `gridKey`, if any. */
declare function savedColumnWidths(gridKey: string): Readonly<Record<string, number>> | undefined;
/** Starting widths for a grid that has none saved: in memory only, until the person drags a column. */
declare function suggestColumnWidths(gridKey: string, widths: Record<string, number>): void;

export { savedColumnWidths, setHiddenColumns, suggestColumnWidths, useHiddenColumns };
