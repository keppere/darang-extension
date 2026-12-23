// Types shared by the main process and the renderer for the database backup (a server-dialect mirror).

export type BackupRunStatus =
  | 'running'
  | 'success'
  /** Finished, but something could not be mirrored (a table that failed, an object that could not be read). */
  | 'partial'
  | 'failed'
  | 'cancelled'
  /** The app closed during the run; the next run continues it. */
  | 'interrupted'
  /** Not started: the connection was locked or unreachable, or a safety check refused. */
  | 'skipped';

export type BackupRunTrigger = 'manual' | 'scheduled';

export type BackupPhase = 'preflight' | 'plan' | 'drop' | 'tables' | 'objects' | 'done';

export interface BackupProgress {
  phase: BackupPhase;
  /** The table being worked on, in the tables phase. */
  table?: string;
  tablesDone: number;
  tablesTotal: number;
  rowsCopied: number;
  message?: string;
  /** Set while a statement has waited a long time (a lock on a table, a slow server): what the run is waiting for. */
  waiting?: string;
}

export type TableOutcomeAction =
  | 'unchanged'
  | 'repaired'
  | 'reloaded'
  /** The table was missing or its structure differed, so it was created from the source's definition. */
  | 'created'
  | 'skipped'
  | 'failed';

/** Why a table (or another object) was made again from the source's definition. */
export type RebuildReason =
  /** The destination did not have it. */
  | 'missing'
  /** The source's definition changed since the last run (a column added or removed, a type changed...). */
  | 'source-changed'
  /** The destination's definition no longer is what the last run left (someone altered it). */
  | 'destination-changed'
  /** No earlier run to compare with, and the two definitions differ. */
  | 'differs';

export interface TableOutcome {
  table: string;
  action: TableOutcomeAction;
  rowsCopied: number;
  rowsReplaced: number;
  ms: number;
  /** The structure was rebuilt as well as the rows. */
  recreated?: boolean;
  /** Why the table was created or rebuilt. */
  reason?: RebuildReason;
  error?: string;
}

export interface ObjectCounts {
  created: number;
  recreated: number;
  dropped: number;
  /** Objects whose definition the source account may not read: left untouched on the destination. */
  unreadable: string[];
  /** Objects that could not be created on the destination, with the reason. */
  failed: string[];
}

/** Why a run stopped before changing anything: it would drop a suspicious share of the destination. */
export interface DropGuardInfo {
  reason: 'source-empty' | 'large-drop';
  dropCount: number;
  destinationObjectCount: number;
  names: string[];
}

export interface BackupRunSummary {
  runId: string;
  jobId: string;
  trigger: BackupRunTrigger;
  status: BackupRunStatus;
  startedAt: number;
  finishedAt: number | null;
  tablesTotal: number;
  tablesDone: number;
  rowsCopied: number;
  rowsReplaced: number;
  objects: ObjectCounts;
  warnings: string[];
  error: string | null;
  dropGuard: DropGuardInfo | null;
}

export interface BackupRunDetail extends BackupRunSummary {
  tables: TableOutcome[];
}

export interface BackupJob {
  id: string;
  name: string;
  sourceConnectionId: string;
  targetConnectionId: string;
  /** The database has the same name on both sides. The two connections are of the same dialect. */
  database: string;
  /** 0 = manual only. Otherwise the app asks when a run is this many days old. */
  intervalDays: number;
  throttleMs: number;
  snapshotWindowSec: number;
  excludedTables: string[];
  /** Tables whose full hashes would not agree after a copy: compared by key and row count from then on. */
  keysOnlyTables: string[];
  sourcePin: string | null;
  targetPin: string | null;
  /** When the user confirmed the destination as a mirror (null = not yet, so no scheduled run). */
  targetConfirmedAt: number | null;
  lastSkippedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface BackupJobView extends BackupJob {
  lastRun: BackupRunSummary | null;
  lastSuccessAt: number | null;
  /** When the app will next ask, or null for a manual job or one that is not confirmed. */
  nextDueAt: number | null;
  running: boolean;
  /** A connection of this job no longer exists. */
  broken: 'source-missing' | 'target-missing' | null;
}

export interface BackupJobInput {
  id?: string;
  name: string;
  sourceConnectionId: string;
  targetConnectionId: string;
  database: string;
  intervalDays: number;
  throttleMs: number;
  snapshotWindowSec: number;
  excludedTables: string[];
  /**
   * Confirms the destination in the same step as the save, from the check the window just showed (`checkId` of its
   * `backup:preflight`): the typed name is judged against what that check found, and the two servers are pinned from it,
   * so a new backup is checked once, not again on a confirm screen.
   */
  confirm?: { checkId: string; typedName: string };
}

/** Which kind of server a backup dialect found, in that dialect's own words. */
export type ServerFlavor = string;

export interface ServerIdentity {
  flavor: ServerFlavor;
  /** The full version string, for messages. */
  version: string;
  /** Release series (e.g. `major.minor` or major version). */
  series: string;
  /** Names the physical server. A connection edited to point somewhere else changes it. */
  pin: string;
  maxAllowedPacket: number;
}

export interface BackupPreflight {
  source: ServerIdentity;
  target: ServerIdentity;
  /** Why this pair cannot be mirrored, or null. */
  compatibilityError: string | null;
  /** Set when the two servers are different releases (older destination: a caution), else null. */
  versionNote: string | null;
  sourceDatabaseExists: boolean;
  targetDatabaseExists: boolean;
  sourceTables: string[];
  /** Tables the source account lists but cannot read: a mirror could mistake them for deleted. */
  inaccessibleTables: string[];
  /** Features the source uses that the destination's release does not have (empty when the releases match). */
  fitWarnings?: string[];
  /** Privilege gaps found during preflight (unreadable tables, missing routine/event/trigger privileges). */
  privilegeGaps?: string[];
  /** Objects on the destination that the source does not have (they would be dropped). */
  targetOnlyCount: number;
  targetObjectCount: number;
  sourceObjectCount: number;
  /** Data + index bytes of the source (an estimate). */
  estimatedBytes: number;
}

export interface BackupPreflightResult {
  sourceVersion: string;
  targetVersion: string;
  compatibilityError: string | null;
  /** The two servers are different releases: what that means for this backup, or null when they match. */
  versionNote?: string | null;
  /** Features the source uses that the destination's release does not have. Empty when the releases match. */
  fitWarnings?: string[];
  sourceDatabaseExists: boolean;
  targetDatabaseExists: boolean;
  sourceTables: string[];
  inaccessibleTables: string[];
  /** Privilege gaps found during preflight (unreadable tables, missing routine/event/trigger privileges). */
  privilegeGaps?: string[];
  /** Objects on the destination the mirror would remove. */
  targetOnlyCount: number;
  targetObjectCount: number;
  sourceObjectCount: number;
  estimatedBytes: number;
  /** "small" | "large" | "very-large": drives the size warning in the dialog. */
  sizeClass: 'small' | 'large' | 'very-large';
  /** The destination exists and holds objects, so the user must type its name to confirm. */
  needsTypedConfirmation: boolean;
}

/** What a confirmation says when the check it was made from is gone or too old: the window runs the check again. */
export const BACKUP_CHECK_OUT_OF_DATE =
  'The check of the two servers is out of date. It is being run again: look at the result, then confirm.';

/** The steps of a check of the two servers, in the order they run (the labels are the app's, in `backupView.ts`). */
export const BACKUP_CHECK_STEPS = [
  'connect',
  'versions',
  'database',
  'objects',
  'tables',
  'size'
] as const;
export type BackupCheckStep = (typeof BACKUP_CHECK_STEPS)[number];

/** `failed` is a step that found a blocking problem or threw; `skipped` is one that cannot run because of an earlier one. */
export type BackupCheckState = 'running' | 'done' | 'warning' | 'failed' | 'skipped';

/** What `backup:check-progress` carries: one step of the check the window asked for with this `checkId`. */
export interface BackupCheckEvent {
  checkId: string;
  step: BackupCheckStep;
  state: BackupCheckState;
  /** A count while the step runs ("12 of 310 tables"). Never a table name, a version or an error text. */
  detail?: string;
}

/**
 * A snapshot keeps a metadata lock on every table it has read until it ends, which makes an ALTER TABLE on the source
 * wait (and everything queued behind that ALTER wait too). A short window releases those locks often; a run that fits
 * inside one window is still fully consistent.
 */
export const DEFAULT_SNAPSHOT_WINDOW_MS = 30_000;

export type BackupRunOutcome =
  'success' | 'partial' | 'failed' | 'cancelled' | 'needs-confirmation';

/** Result returned by `runBackup` (in the job worker) to main's `BackupService` for persistence. */
export interface BackupRunResult {
  outcome: BackupRunOutcome;
  tablesTotal: number;
  tablesDone: number;
  /** Why a cancelled run stopped (`'quit'` when the app closed). */
  cancelReason?: string;
  tables: TableOutcome[];
  objects: ObjectCounts;
  rowsCopied: number;
  rowsReplaced: number;
  warnings: string[];
  error?: string;
  dropGuard?: DropGuardInfo;
  /** Tables that ended this pass verified, for a resumed pass. */
  completedTables: string[];
  /** Tables whose full hashes still differed after a copy. */
  unstableTables: string[];
  /** Each verified table's source structure (a hash), for a resumed pass. */
  completedSignatures: Record<string, string>;
  /** Tables dropped and created again this run: whatever was remembered about their rows no longer holds. */
  rebuiltTables: string[];
  /** What this run left in sync, to hand to the next run as `knownState`. Null when the run did not get far enough. */
  objectState: Record<string, [string, string]> | null;
  snapshotWindows: number;
}

/** What a backup job's direct progress port carries: the run's progress, and whose it is. */
export interface BackupProgressEvent extends BackupProgress {
  jobId: string;
  runId: string;
}

/** What `backup:due` carries: the jobs the app should ask the user about. */
export interface BackupDueEvent {
  jobs: BackupJobView[];
}
