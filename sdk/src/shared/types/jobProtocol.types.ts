// ──────────────────────────────────────────────
// Typed control-plane messages between main (`JobHost`) and the pooled job worker (`job-worker.ts`),
// plus the authoritative `job:settled` event main sends to the renderer after finalization or crash.
// ──────────────────────────────────────────────

import type {
  BackupCheckState,
  BackupCheckStep,
  BackupPreflight,
  BackupRunResult
} from './backup.types';
import type { DialectId } from './connection.types';
import type { ExportResult, ExportRunRequest } from './export.types';
import type { RunFileOptions, RunFileResult, RunFileScan } from './query.types';
import type { PackageModuleRef } from '../extension-api/runtimePackages';
import type { JobKind } from './jobPort.types';

export interface TabularImportJobRequest {
  database: string;
  filePath: string;
  tableName: string;
  mode: 'create' | 'append';
  delimiter?: string;
  schema?: string;
}

export interface TabularImportResult {
  inserted: number;
  total: number;
  columns: string[];
  errors: string[];
}

export interface RunSqlFileJobRequest {
  connectionId: string;
  filePath: string;
  database?: string;
  options?: RunFileOptions;
}

export interface ScanSqlFileJobRequest {
  filePath: string;
  dialect: DialectId;
}

/**
 * Plain-data request sent to the pooled job worker for a database backup mirror (A4).
 * Carries no `Set` or `Map` instances so it clones cleanly over `utilityProcess.postMessage`.
 */
export interface BackupJobWorkerRequest {
  /** The `backup_jobs.id` that owns this run (attached to emitted `BackupProgressEvent`s). */
  backupJobId: string;
  database: string;
  excludedTables?: readonly string[];
  throttleMs?: number;
  snapshotWindowMs?: number;
  allowLargeDrop?: boolean;
  /** Tables an earlier, interrupted pass already verified. */
  skipTables?: readonly string[];
  /** Source structure signature hash per verified table. */
  skipSignatures?: Readonly<Record<string, string>>;
  /** What earlier runs left in sync, by object key. */
  knownState?: Readonly<Record<string, readonly [string, string]>>;
  /** Tables compared by key and row count only. */
  keysOnlyTables?: readonly string[];
  /** Optional runner tuning overrides (used in tests). */
  sourceLockWaitSec?: number;
  chunkRows?: number;
  leafRows?: number;
  noWindowFunctions?: boolean;
}

/** The check of the two servers before a backup is confirmed or run (`backup:preflight`, `backup:confirm-target`). */
export interface BackupCheckJobRequest {
  database: string;
}

/** One of the jobs in `DialectMain.jobs` of the source connection's dialect; the pack checked the request in main. */
export interface DialectJobStart {
  job: string;
  request: unknown;
}

/** Metadata main passes alongside each direct DB-worker MessagePort transferred to the job worker. */
export interface DbPortDescriptor {
  role: 'source' | 'target';
  connectionId: string;
  dialect: DialectId;
  serverVersion?: string;
  /** True when the underlying adapter already reported MariaDB (e.g. test fixtures without a version state). */
  isMariaDB?: boolean;
  /** Optional allowlist of implemented adapter method names for partial in-process adapters (tests). */
  implementedMethods?: readonly string[];
}

export type JobStartSpec =
  | { kind: 'import-tabular'; request: TabularImportJobRequest }
  | { kind: 'import-sql-file'; request: RunSqlFileJobRequest }
  | { kind: 'scan-sql-file'; request: ScanSqlFileJobRequest }
  | { kind: 'export'; request: ExportRunRequest }
  | { kind: 'backup'; request: BackupJobWorkerRequest }
  | { kind: 'backup-check'; request: BackupCheckJobRequest }
  | { kind: 'dialect'; request: DialectJobStart };

export type JobDonePayload =
  | { kind: 'import-tabular'; result: TabularImportResult }
  | { kind: 'import-sql-file'; result: RunFileResult }
  | { kind: 'scan-sql-file'; result: RunFileScan }
  | { kind: 'export'; result: ExportResult; clipboardText?: string }
  | { kind: 'backup'; result: BackupRunResult }
  | { kind: 'backup-check'; result: BackupPreflight }
  | { kind: 'dialect'; result: unknown };

export type JobCancelReason = 'cancelled' | 'quit';

/** Main → job worker control messages. Transferred ports order for `start`: `[...dbPorts, ...progressPorts]`. */
export type JobWorkerRequest =
  | {
      type: 'start';
      jobId: string;
      traceId?: string;
      spec: JobStartSpec;
      dbPorts: DbPortDescriptor[];
      progressPortCount: number;
      dialectEntries: Partial<Record<DialectId, PackageModuleRef>>;
    }
  | {
      type: 'cancel';
      jobId: string;
      reason?: JobCancelReason;
    };

/** Job worker → main control messages. */
export type JobWorkerMessage =
  | { type: 'warning'; jobId: string; message: string }
  /** A step of a `backup-check`. It goes to main, which sends it to the window under the window's `checkId`. */
  | {
      type: 'check-step';
      jobId: string;
      step: BackupCheckStep;
      state: BackupCheckState;
      detail?: string;
    }
  | { type: 'done'; jobId: string; payload: JobDonePayload }
  | {
      type: 'failed';
      jobId: string;
      error: string;
      errorCode?: unknown;
      errorErrno?: number;
      errorFatal?: boolean;
    }
  | { type: 'cancelled'; jobId: string; reason: JobCancelReason; error: string };

/** Authoritative terminal event pushed from main to the window (`IpcEvents['job:settled']`). */
export type JobSettledEvent =
  | { jobId: string; kind: JobKind; outcome: 'done'; payload: JobDonePayload }
  | {
      jobId: string;
      kind: JobKind;
      outcome: 'failed';
      error: string;
      errorCode?: unknown;
      errorErrno?: number;
      errorFatal?: boolean;
    }
  | { jobId: string; kind: JobKind; outcome: 'cancelled'; error: string; reason: JobCancelReason };
