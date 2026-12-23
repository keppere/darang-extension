// ── Database / Table Export (SQL, CSV, JSON, live transfer — A4 job worker) ──

/** Progress of `export:run`, per table / object. */
export interface ExportProgress {
  table: string;
  rows: number;
  total: number;
  percent: number;
}

export interface ExportRunOptions {
  includeStructure?: boolean;
  includeData?: boolean;
  includeDropTable?: boolean;
  createDatabase?: boolean;
  dropDatabase?: boolean;
  maxInsertSize?: number;
  csvDelimiter?: string;
  csvHeader?: boolean;
  jsonFormat?: 'array' | 'lines';
  stripDefiner?: boolean;
}

export interface ExportRunRequest {
  connectionId: string;
  database: string;
  table?: string;
  selectedTables?: string[];
  selectedViews?: string[];
  selectedTriggers?: string[];
  selectedEvents?: string[];
  selectedFunctions?: string[];
  selectedSequences?: string[];
  format: 'sql' | 'csv' | 'json';
  destination: 'file' | 'connection' | 'clipboard';
  filePath?: string;
  targetConnectionId?: string;
  targetDatabase?: string;
  options: ExportRunOptions;
}

export interface ExportResult {
  success: boolean;
  rowsExported: number;
  warnings: string[];
}

// ── Native file export (engine COPY … TO and EXPORT DATABASE) ────────────────

export type NativeExportFormat = 'parquet' | 'csv' | 'json';

/** What a native export writes. A table or view and a query go to one file; a database goes to a folder. */
export type NativeExportSource =
  | { kind: 'table'; database: string; schema: string; table: string }
  | { kind: 'query'; database?: string; sql: string }
  | { kind: 'database'; database: string };

export interface NativeExportRequest {
  source: NativeExportSource;
  /** A database export writes Parquet or CSV only. */
  format: NativeExportFormat;
  /** Absolute path of the file, or of the folder for a database export. */
  path: string;
}

export interface NativeExportResult {
  path: string;
  /** Rows written. A database export reports none. */
  rows?: number;
  /** Columns whose types were converted for fidelity (e.g. HUGEINT/UHUGEINT converted to VARCHAR in Parquet). */
  convertedColumns?: string[];
}
