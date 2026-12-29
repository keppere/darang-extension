export interface ViewPreviewArgs {
  viewName: string;
  /** The `SELECT …` body of the view. */
  body: string;
  database: string;
  schema?: string;
  mode: 'create' | 'edit';
  /** The view's prior name, for an edit that renames it. */
  originalName?: string;
  /** Ignored by dialects that don't support the view-algorithm clause. */
  algorithm?: string;
  securityType?: string;
  checkOption?: string;
  /** The account the view runs as, kept when the view is saved again. */
  definer?: string;
  /** SQL Server only: WITH SCHEMABINDING */
  schemaBinding?: boolean;
}

/**
 * Per-dialect description of which (non-materialized) View Editor controls exist and how the
 * `CREATE VIEW` preview SQL is built. Mirrors src/dialects/trigger-editor — the editor reads
 * one capability object instead of `dialect === 'x'` branches. Materialized views are a
 * separate Postgres-only flow handled directly in ViewEditor.tsx.
 */
export interface ViewEditorCapabilities {
  /** Whether the editor offers the `ALGORITHM = {UNDEFINED|MERGE|TEMPTABLE}` header control. */
  supportsAlgorithm: boolean;
  /** Whether the editor offers the `SQL SECURITY {DEFINER|INVOKER}` header control. */
  supportsSecurity: boolean;
  /** Whether the editor offers the `WITH {CASCADED|LOCAL} CHECK OPTION` header control. */
  supportsCheckOption: boolean;
  /** SQL Server: WITH SCHEMABINDING (required for indexed views). */
  supportsSchemaBinding?: boolean;
  /** Short note shown under the Name field in edit mode, e.g.
   *  "saved as DROP VIEW + CREATE VIEW". Omit when an in-place replace is available. */
  editModeNote?: string;
  /** Builds the SQL shown on the "SQL Code" preview tab (and, by extension, what Save runs). */
  buildPreviewSql(args: ViewPreviewArgs): string;
}
