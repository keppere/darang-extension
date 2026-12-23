// A database engine reading a data file itself (`read_csv` / `read_parquet` / `read_json`). The engine infers the
// column types and streams the file; Darang only names the file and the table.

export type NativeImportFormat = 'csv' | 'parquet' | 'json';

export interface NativeImportRequest {
  /** The catalog (database) the table lives in. */
  database: string;
  schema: string;
  table: string;
  /** Absolute path of the file. */
  path: string;
  /** `create` makes a new table from the file; `append` adds the rows to an existing one, matching columns by name. */
  mode: 'create' | 'append';
  /** Taken from the file's extension when absent. */
  format?: NativeImportFormat;
  /** CSV field delimiter, one character. Detected when absent (a `.tsv` file defaults to a tab). */
  delimiter?: string;
}

export interface NativeImportResult {
  format: NativeImportFormat;
  rows: number;
  /** The table's columns after the import, with the types the engine chose. */
  columns: { name: string; type: string }[];
  /** Warning message when fewer rows were imported than the file contained (e.g. malformed CSV). */
  warning?: string;
}
