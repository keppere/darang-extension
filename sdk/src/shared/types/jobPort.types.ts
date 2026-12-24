// ──────────────────────────────────────────────
// A4: live progress and warnings of a long job stream straight
// from the pooled job worker to the window over a MessagePort (same handoff pattern as A2 result ports).
// Authoritative completion arrives from main on `job:settled` after main-side finalization or crash cleanup.
// ──────────────────────────────────────────────

import type { BackupProgressEvent } from './backup.types';
import type { ExportProgress } from './export.types';

export type { BackupProgressEvent, ExportProgress };

/** The IPC channel main uses with `webContents.postMessage` to transfer the window's end of a job port. */
export const JOB_PORT_EVENT = 'job:port';

/** Preload re-posts the port into the page as a window message of this type (a MessagePort can't cross contextBridge). */
export const JOB_PORT_WINDOW_MESSAGE = 'darang:job-port';

export type JobKind =
  | 'import-tabular'
  | 'import-sql-file'
  | 'scan-sql-file'
  | 'export'
  | 'backup'
  | 'backup-check'
  | 'dialect';

/** What main sends alongside the transferred window end of a job progress port. */
export interface JobPortHandoff {
  jobId: string;
  kind: JobKind;
}

/** The window message preload posts into the page; the port is `event.ports[0]`. */
export interface JobPortWindowMessage {
  type: typeof JOB_PORT_WINDOW_MESSAGE;
  jobId: string;
  kind: JobKind;
}

/** Throttled progress of `data:import-file`. */
export interface ImportTabularProgress {
  rowsImported: number;
  totalRows: number;
  percent: number;
}

/** Throttled progress of `query:execute-file`. */
export interface ExecuteFileProgress {
  connectionId: string;
  statementsCount: number;
  bytesProcessed: number;
  totalBytes: number;
  percent: number;
}

export type JobProgressPayload =
  | { kind: 'import-tabular'; progress: ImportTabularProgress }
  | { kind: 'import-sql-file'; progress: ExecuteFileProgress }
  | { kind: 'export'; progress: ExportProgress }
  | { kind: 'backup'; progress: BackupProgressEvent }
  /** A pack's own job; `runDialectJob` gives its progress the type the pack declared. */
  | { kind: 'dialect'; progress: unknown };

/** Job worker → window messages over the direct job progress port. */
export type JobPortMessage =
  | { type: 'progress'; payload: JobProgressPayload }
  | { type: 'warning'; message: string }
  | { type: 'end' };
