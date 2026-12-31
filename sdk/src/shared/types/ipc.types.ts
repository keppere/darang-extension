import type { ConnectionConfig, ConnectionState, DbServerStats } from './connection.types';
import type { ConnectionTestResult } from './connectionTest.types';
import type {
  AISettings,
  AIProvider,
  AIAppContext,
  AIChatResult,
  AITokenUsage,
  AIActionOutcome,
  AIApprovalResult,
  AIPresentResult,
  ChatScoped,
  AIAuditEntry,
  AIConnectionTestResult,
  AIDataPolicy,
  AITurnMeta,
  AIAuthMethod,
  AIAppReadReply,
  AICliKind,
  AICliStatus
} from './ai.types';
import type { UserProfile, MasterKeyStatus } from './auth.types';
import type { MergePlan, MergeResult, SyncStatus } from './sync.types';
import type { DeviceList } from './device.types';
import type { UsageStatus } from './usage.types';
import type { ActivationEvent } from '../extension-api/activation';
import type {
  AccountExtensionOffer,
  ExtensionActivationResult,
  ExtensionCrashReport,
  ExtensionInstallResult,
  ExtensionPackageInfo,
  ExtensionOwnership,
  ExtensionsStatus,
  ExtensionUninstallPlan,
  MissingKindItem,
  RendererActivationReport
} from '../extension-api/runtimePackages';
import type { ExtensionCatalog } from '../extension-api/catalog';
import type { QueryMode } from '../extension-api/dialects/queryExecution';
export type { MasterKeyStatus };
import type { RoutineIdentity } from '../utils/routineLabels';
import type { TriggerIdentity } from '../utils/triggerLabels';
import type { FileListing } from './files.types';
import type { CloudDocument } from './document.types';
import type {
  QueryResult,
  TableInfo,
  ColumnInfo,
  IndexInfo,
  ForeignKeyInfo,
  CheckConstraintDefinition,
  ExclusionConstraintDefinition,
  QueryHistoryEntry,
  TableDefinition,
  ViewDefinition,
  TriggerInfo,
  TriggerDefinition,
  EventInfo,
  EventDefinition,
  ObjectSaveResult,
  FunctionInfo,
  FunctionDefinition,
  SequenceInfo,
  EnumTypeInfo,
  CompositeTypeInfo,
  DomainInfo,
  PartitionedTableInfo,
  ErdTableData,
  ErdNodePosition,
  RoleInfo,
  RoleDefinition,
  GrantInfo,
  GrantDefinition,
  RlsPolicyInfo,
  RlsPolicyDefinition,
  RlsStatusInfo,
  ExtensionInfo,
  AvailableExtensionInfo,
  TopQueryInfo,
  RunFileOptions,
  RunFileScan
} from './query.types';
import type { NativeImportRequest, NativeImportResult } from './import.types';
import type { ExportRunRequest, NativeExportRequest, NativeExportResult } from './export.types';
import type {
  BackupJobInput,
  BackupJobView,
  BackupPreflightResult,
  BackupRunDetail,
  BackupRunSummary
} from './backup.types';

// ── Connection channels ───────────────────────
/**
 * One object from the local schema index.
 *
 * `detail` carries facts rather than presentation — a raw row count the
 * renderer formats in the viewer's locale, and the adapter's own size string.
 */
export interface SchemaIndexHit {
  connectionId: string;
  database: string;
  schemaName: string;
  /** The schema registry's own EntityKind — 'tables', 'triggers', 'domains', … */
  kind: string;
  name: string;
  detail?: {
    rowCount?: number;
    size?: string;
    text?: string;
    /** A function or procedure, whose row is named by the label its list shows. */
    routine?: RoutineIdentity;
    /** A trigger, whose row is named the same way. */
    trigger?: TriggerIdentity;
  } | null;
  /** When this row was last read from the server. */
  indexedAt: number;
}

/**
 * One tab as a saved tab session holds it: what `projectTabForPersist` (src/store/tabs/tabs.session.ts)
 * writes. The renderer owns the shape (and old rows carry fields since retired), so main and the contract
 * keep it open past the id.
 */
export type StoredTab = { id: string } & Record<string, unknown>;

/** A saved tab session (`session:save-tabs` / `session:load-tabs`), stored as JSON exactly as sent. */
export interface TabSessionSnapshot {
  tabs: StoredTab[];
  activeTabId: string | null;
}

/**
 * The cloud copy of the workspace session (`session:get` / `session:save`). Its `activeTabs` is whatever the
 * server holds; the one reader (`restoreCloudSession`) checks it for `{ tabs, activeTabId }` itself.
 */
export interface CloudSessionSnapshot {
  activeTabs: unknown;
}

/** One connection in the native menu's Recent and per-project submenus. */
export interface MenuRecentItem {
  id: string;
  label: string;
}

/** `menu:update-recent` (a `trustedHandle` channel, outside `IpcChannels`): the native menu's lists. */
export interface MenuRecentPayload {
  recentItems: MenuRecentItem[];
  projects: { label: string; submenu: MenuRecentItem[] }[];
  hasActiveDatabase: boolean;
}

/** A value of `data:import-rows`. */
export type ImportCell = string | boolean | null;

export interface IpcChannels {
  // Connection management
  'connection:add': { req: ConnectionConfig; res: void };
  'connection:update': { req: ConnectionConfig; res: void };
  'connection:remove': { req: { id: string }; res: void };
  'connection:list': { req: void; res: ConnectionConfig[] };
  'connection:connect': { req: { id: string; password?: string }; res: ConnectionState };
  'connection:disconnect': { req: { id: string }; res: void };
  'connection:ping': { req: { id: string }; res: boolean };
  'connection:test': { req: ConnectionConfig; res: ConnectionTestResult };
  'connection:get-databases': {
    req: ConnectionConfig;
    res: { success: boolean; databases?: string[]; error?: string };
  };
  'connection:get-stats': { req: { connectionId: string; database?: string }; res: DbServerStats };

  /** The extension packages loaded at this start: fixed until a restart. */
  'extensions:list': { req: void; res: ExtensionPackageInfo[] };
  'extensions:uninstall-plan': { req: { id: string }; res: ExtensionUninstallPlan };
  /** What this machine recorded each extension owns, installed or not: the names placeholders show. */
  'extensions:ownership': { req: void; res: ExtensionOwnership };
  /** Applies on the next start (K7); `removeData` deletes its connections on every device (decision 18). */
  'extensions:uninstall': { req: { id: string; removeData: boolean }; res: void };
  /** The catalog (§3.7) as last read; `refresh` reads it from the server first. Null when this device never read it. */
  'extensions:catalog': { req: { refresh?: boolean }; res: ExtensionCatalog | null };
  /** The signed-in account's extensions this device has not installed (decision 7), as of the last sync. */
  'extensions:account-offer': { req: void; res: AccountExtensionOffer };
  /** Saved hosts, clusters and other kind items whose extension is not installed: placeholders (§3.6). */
  'extensions:missing-kind-items': { req: void; res: MissingKindItem[] };
  /** What applies at the next start, installs running now, and whether the first-run picker is due. */
  'extensions:status': { req: void; res: ExtensionsStatus };
  /** Downloads the catalog's build of `id` (at `version`, when given), verifies and installs it for the next start. */
  'extensions:install': { req: { id: string; version?: string }; res: ExtensionInstallResult };
  /** Installs a `.dxt` the user picks in main's dialog (no path argument, plan §4); undefined when cancelled. */
  'extensions:install-from-file': { req: void; res: ExtensionInstallResult | undefined };
  /** The first-run picker was answered (installed or skipped): it does not show again on this device. */
  'extensions:first-run-done': { req: void; res: void };
  /** "Restart to apply" (K7). */
  'extensions:restart': { req: void; res: void };
  /** Extensions that crashed this session, and those turned off after crashing at several starts in a row (B2). */
  'extensions:crashes': { req: void; res: ExtensionCrashReport };
  /** The renderer reports which extensions activated at this start and which threw (B2). */
  'extensions:renderer-activation': { req: RendererActivationReport; res: void };
  /** Turns an extension off or on (it stays installed and loaded); applies live, else at the next start. */
  'extensions:set-enabled': { req: { id: string; enabled: boolean }; res: void };
  /** The window finished the `extensions:live` request `requestId` (activated, or removed, the renderer half). */
  'extensions:live-done': { req: { requestId: string }; res: void };
  /** Turns an extension back on after repeated boot crashes turned it off; applies at the next start. */
  'extensions:turn-on': { req: { id: string }; res: void };
  /** Activates any lazy main-process extensions matching `event` (B3). */
  'extensions:activate': { req: { event: ActivationEvent }; res: ExtensionActivationResult };

  /** Open a link from the app's own text (assistant markdown) in the system browser: http, https or mailto only. */
  'app:open-external': { req: { url: string }; res: void };

  // This machine's files, for the SFTP tab. Contents never pass through here.
  'localfs:pick-folder': { req: { title?: string; defaultPath?: string }; res: string | undefined };
  'localfs:pick-files': { req: { title?: string }; res: string[] };
  /** Open with the default app — refused for anything that could run. */
  'localfs:open': { req: { path: string }; res: { opened: boolean; reason?: string } };
  'localfs:reveal': { req: { path: string }; res: void };
  'localfs:home': { req: void; res: string };
  /** Drives on Windows, "/" elsewhere. */
  'localfs:roots': { req: void; res: string[] };
  /** A typed folder made absolute: `~` from home, relative from `from`. */
  'localfs:resolve': { req: { path: string; from?: string }; res: string };
  'localfs:list': { req: { path: string }; res: FileListing };
  'localfs:mkdir': { req: { path: string }; res: void };
  /** Create an empty file; fails if anything is already there. */
  'localfs:touch': { req: { path: string }; res: void };
  /** Rename; fails if the new name is taken (never replaces). */
  'localfs:rename': { req: { from: string; to: string }; res: void };
  /** Move to the OS trash — never a permanent delete. */
  'localfs:trash': { req: { paths: string[] }; res: void };

  // Project management
  'project:list': { req: void; res: Array<{ id: string; name: string }> };
  'project:create': { req: { name: string }; res: { id: string; name: string } };
  'project:update': { req: { id: string; name: string }; res: { id: string; name: string } };
  'project:delete': { req: { id: string }; res: { success: boolean } };

  // Schema exploration & management
  'schema:databases': { req: { connectionId: string }; res: string[] };

  // ── Local schema index ────────────────────────────────────────────────────
  // A local record of each connection's structure, so tables can be searched —
  // and a disconnected connection browsed — without a live session. Local only:
  // this is never synced to the server.
  'schema:index-ensure': {
    /**
     * `firstDatabase` is crawled before the rest — see SchemaIndexService.
     * `force` re-crawls a connection that has been indexed before, which is what
     * "Refresh cached structure" asks for; without it an indexed connection is
     * left alone.
     */
    req: { connectionId: string; firstDatabase?: string; force?: boolean };
    /** True when this call ran a crawl. */
    res: boolean;
  };
  'schema:index-database': {
    req: { connectionId: string; database: string };
    /** How many objects were recorded, or -1 when the crawl was abandoned. */
    res: number;
  };
  'schema:index-search': {
    req: { query: string; connectionId?: string; limit?: number };
    res: SchemaIndexHit[];
  };
  /**
   * Search database *names*, not the objects inside them — `schema:index-search`
   * only ever matches `schema_index` rows (tables/views/etc.), so a database
   * with no same-named object was unfindable by its own name.
   */
  'schema:index-search-databases': {
    req: { query: string; connectionId?: string; limit?: number };
    res: { connectionId: string; database: string; indexedAt: number }[];
  };
  'schema:index-list': {
    req: { connectionId: string; database: string; schemaName?: string };
    res: SchemaIndexHit[];
  };
  'schema:index-status': {
    req: { connectionId: string };
    res: {
      indexing: boolean;
      databases: { database: string; indexedAt: number; objectCount: number }[];
    };
  };
  /**
   * What the index holds for every connection, so the UI can say which ones
   * search is blind to rather than quietly returning fewer results.
   */
  'schema:index-coverage': {
    req: Record<string, never>;
    res: { connectionId: string; databases: number; indexedAt: number }[];
  };
  'schema:index-cancel': { req: { connectionId: string }; res: void };
  'schema:index-purge': { req: { connectionId: string }; res: void };

  /**
   * Tell the other windows that a database's structure changed.
   *
   * `schema-changed` is a DOM event, so it never leaves the window that raised
   * it — DDL run in one window left every other window's tree and index stale.
   * The main process relays it, being the only thing all windows share.
   */
  'schema:changed': {
    req: { connectionId?: string; database?: string; schema?: string };
    res: void;
  };
  'schema:collations': { req: { connectionId: string }; res: string[] };
  'schema:create-database': {
    req: { connectionId: string; name: string; collation?: string };
    res: void;
  };
  'schema:drop-database': { req: { connectionId: string; name: string }; res: void };
  'schema:edit-database': {
    req: { connectionId: string; oldName: string; newName: string; collation?: string };
    res: void;
  };
  'schema:tables': {
    req: { connectionId: string; database: string; schema?: string };
    res: TableInfo[];
  };
  'schema:columns': {
    req: { connectionId: string; database: string; table: string; schema?: string };
    res: ColumnInfo[];
  };
  'schema:indexes': {
    req: { connectionId: string; database: string; table: string; schema?: string };
    res: IndexInfo[];
  };
  'schema:foreign-keys': {
    req: { connectionId: string; database: string; table: string; schema?: string };
    res: ForeignKeyInfo[];
  };
  'schema:check-constraints': {
    req: { connectionId: string; database: string; table: string; schema?: string };
    res: CheckConstraintDefinition[];
  };
  'schema:exclusion-constraints': {
    req: { connectionId: string; database: string; table: string; schema?: string };
    res: ExclusionConstraintDefinition[];
  };
  'schema:create-table': {
    req: { connectionId: string; database: string; definition: TableDefinition; schema?: string };
    res: void;
  };
  'schema:partition-info': {
    req: { connectionId: string; database: string; table: string; schema?: string };
    res: PartitionedTableInfo;
  };
  'schema:create-table-partition': {
    req: {
      connectionId: string;
      database: string;
      parentTable: string;
      partitionName: string;
      forValuesClause: string;
      schema?: string;
    };
    res: void;
  };
  'schema:drop-table-partition': {
    req: {
      connectionId: string;
      database: string;
      parentTable: string;
      partitionName: string;
      schema?: string;
    };
    res: void;
  };
  'schema:drop-table': {
    req: { connectionId: string; database: string; table: string; schema?: string };
    res: void;
  };
  'schema:edit-table': {
    req: {
      connectionId: string;
      database: string;
      oldName: string;
      definition: TableDefinition;
      schema?: string;
    };
    res: void;
  };

  // Views
  'schema:get-view': {
    req: { connectionId: string; database: string; viewName: string; schema?: string };
    res: ViewDefinition;
  };
  // `originalName` is the object a save edits, under the name it has in the database. Left out for a new one.
  'schema:create-or-replace-view': {
    req: {
      connectionId: string;
      database: string;
      definition: ViewDefinition;
      schema?: string;
      originalName?: string;
    };
    res: ObjectSaveResult | void;
  };
  'schema:drop-view': {
    req: { connectionId: string; database: string; viewName: string; schema?: string };
    res: void;
  };

  // Materialized views
  'schema:get-materialized-view': {
    req: { connectionId: string; database: string; viewName: string; schema?: string };
    res: ViewDefinition;
  };
  'schema:create-materialized-view': {
    req: { connectionId: string; database: string; definition: ViewDefinition; schema?: string };
    res: void;
  };
  'schema:refresh-materialized-view': {
    req: {
      connectionId: string;
      database: string;
      viewName: string;
      schema?: string;
      concurrently?: boolean;
    };
    res: void;
  };
  'schema:drop-materialized-view': {
    req: { connectionId: string; database: string; viewName: string; schema?: string };
    res: void;
  };
  'schema:rename-materialized-view': {
    req: {
      connectionId: string;
      database: string;
      oldName: string;
      newName: string;
      schema?: string;
    };
    res: void;
  };

  // Triggers
  'schema:get-triggers': {
    req: { connectionId: string; database: string; schema?: string };
    res: TriggerInfo[];
  };
  'schema:get-trigger': {
    req: {
      connectionId: string;
      database: string;
      triggerName: string;
      schema?: string;
      /** The table it is on: two tables can each have a trigger of one name. */
      table?: string;
    };
    res: TriggerDefinition;
  };
  'schema:create-trigger': {
    req: { connectionId: string; database: string; definition: TriggerDefinition; schema?: string };
    res: void;
  };
  'schema:update-trigger': {
    req: {
      connectionId: string;
      database: string;
      oldName: string;
      definition: TriggerDefinition;
      schema?: string;
      /** The table the trigger was on before the edit. */
      oldTable?: string;
    };
    res: void;
  };
  'schema:set-trigger-enabled': {
    req: {
      connectionId: string;
      database: string;
      triggerName: string;
      enabled: boolean;
      schema?: string;
    };
    res: void;
  };
  'schema:drop-trigger': {
    req: {
      connectionId: string;
      database: string;
      triggerName: string;
      schema?: string;
      table?: string;
    };
    res: void;
  };

  // Events
  'schema:get-events': { req: { connectionId: string; database: string }; res: EventInfo[] };
  'schema:get-event': {
    req: { connectionId: string; database: string; eventName: string };
    res: EventDefinition;
  };
  'schema:create-event': {
    req: {
      connectionId: string;
      database: string;
      definition: EventDefinition;
      /** The event this save edits, under the name it has in the database. Left out for a new one. */
      originalName?: string;
    };
    res: void;
  };
  'schema:drop-event': {
    req: { connectionId: string; database: string; eventName: string };
    res: void;
  };
  'schema:get-event-scheduler-status': {
    req: { connectionId: string };
    res: 'ON' | 'OFF' | 'DISABLED';
  };
  'schema:toggle-event-scheduler': {
    req: { connectionId: string; status: 'ON' | 'OFF' };
    res: void;
  };

  // Schemas, Functions & Sequences
  'schema:schemas': {
    req: { connectionId: string; database: string; includeSystemSchemas?: boolean };
    res: string[];
  };
  'schema:functions': {
    req: { connectionId: string; database: string; schema?: string };
    res: FunctionInfo[];
  };
  'schema:get-function': {
    req: {
      connectionId: string;
      database: string;
      funcName: string;
      schema?: string;
      argTypes?: string;
    };
    res: FunctionDefinition;
  };
  'schema:create-or-replace-function': {
    req: {
      connectionId: string;
      database: string;
      definition: string;
      schema?: string;
      originalName?: string;
    };
    res: ObjectSaveResult | void;
  };
  'schema:drop-function': {
    req: { connectionId: string; database: string; funcName: string; schema?: string };
    res: void;
  };
  'schema:sequences': {
    req: { connectionId: string; database: string; schema?: string };
    res: SequenceInfo[];
  };

  // Procedures (Postgres: read-only; some server dialects: create + drop)
  'schema:procedures': {
    req: { connectionId: string; database: string; schema?: string };
    res: FunctionInfo[];
  };
  'schema:get-procedure': {
    req: {
      connectionId: string;
      database: string;
      procName: string;
      schema?: string;
      argTypes?: string;
    };
    res: FunctionDefinition;
  };
  'schema:create-or-replace-procedure': {
    req: {
      connectionId: string;
      database: string;
      definition: string;
      schema?: string;
      originalName?: string;
    };
    res: ObjectSaveResult | void;
  };
  'schema:drop-procedure': {
    req: { connectionId: string; database: string; procName: string; schema?: string };
    res: void;
  };

  // Enum types
  'schema:enum-types': {
    req: { connectionId: string; database: string; schema?: string };
    res: EnumTypeInfo[];
  };
  'schema:create-enum-type': {
    req: {
      connectionId: string;
      database: string;
      name: string;
      values: string[];
      schema?: string;
    };
    res: void;
  };
  'schema:add-enum-value': {
    req: { connectionId: string; database: string; name: string; value: string; schema?: string };
    res: void;
  };
  'schema:rename-enum-value': {
    req: {
      connectionId: string;
      database: string;
      name: string;
      oldValue: string;
      newValue: string;
      schema?: string;
    };
    res: void;
  };
  'schema:rename-enum-type': {
    req: {
      connectionId: string;
      database: string;
      oldName: string;
      newName: string;
      schema?: string;
    };
    res: void;
  };
  'schema:drop-enum-type': {
    req: { connectionId: string; database: string; name: string; schema?: string };
    res: void;
  };
  'schema:composite-types': {
    req: { connectionId: string; database: string; schema?: string };
    res: CompositeTypeInfo[];
  };
  'schema:domains': {
    req: { connectionId: string; database: string; schema?: string };
    res: DomainInfo[];
  };
  'schema:roles': {
    req: { connectionId: string };
    res: RoleInfo[];
  };
  'schema:create-role': {
    req: { connectionId: string; definition: RoleDefinition };
    res: void;
  };
  'schema:edit-role': {
    req: { connectionId: string; name: string; definition: RoleDefinition };
    res: void;
  };
  'schema:drop-role': {
    req: { connectionId: string; name: string };
    res: void;
  };
  'schema:role-grants': {
    req: { connectionId: string; database: string; role: string };
    res: GrantInfo[];
  };
  'schema:grant': {
    req: { connectionId: string; database: string; definition: GrantDefinition };
    res: void;
  };
  'schema:revoke': {
    req: { connectionId: string; database: string; definition: GrantDefinition };
    res: void;
  };
  'schema:rls-status': {
    req: { connectionId: string; database: string; table: string; schema?: string };
    res: RlsStatusInfo;
  };
  'schema:set-rls-enabled': {
    req: {
      connectionId: string;
      database: string;
      table: string;
      enabled: boolean;
      forced: boolean;
      schema?: string;
    };
    res: void;
  };
  'schema:policies': {
    req: { connectionId: string; database: string; table: string; schema?: string };
    res: RlsPolicyInfo[];
  };
  'schema:create-policy': {
    req: {
      connectionId: string;
      database: string;
      table: string;
      definition: RlsPolicyDefinition;
      schema?: string;
    };
    res: void;
  };
  'schema:drop-policy': {
    req: { connectionId: string; database: string; table: string; name: string; schema?: string };
    res: void;
  };
  'schema:extensions': {
    req: { connectionId: string; database: string };
    res: ExtensionInfo[];
  };
  'schema:available-extensions': {
    req: { connectionId: string; database: string };
    res: AvailableExtensionInfo[];
  };
  'schema:create-extension': {
    req: { connectionId: string; database: string; name: string; schema?: string };
    res: void;
  };
  'schema:drop-extension': {
    req: { connectionId: string; database: string; name: string };
    res: void;
  };
  'schema:pg-stat-statements-available': {
    req: { connectionId: string; database: string };
    res: boolean;
  };
  'schema:top-queries': {
    req: {
      connectionId: string;
      database: string;
      orderBy: 'total_time' | 'mean_time' | 'calls';
      limit: number;
    };
    res: TopQueryInfo[];
  };

  // Query execution
  'query:execute': {
    req: {
      connectionId: string;
      database?: string;
      sql: string;
      params?: unknown[];
      isInternal?: boolean;
      tabId?: string;
      isQueryTab?: boolean;
      mode?: QueryMode;
      targetIndex?: string;
      origin?: 'widget';
      /** Unique per run. Lets `query:cancel` stop this one statement. */
      queryId?: string;
      /** Deliver at most this many rows of the first result set (result gets `truncated`). */
      maxRows?: number;
      /** The caller asserts this statement must not write. The main process re-checks it with the shared guard before dispatch. */
      readOnly?: boolean;
      /**
       * Required when the call streams (a `tabId` and not internal, or a widget run): its rows arrive on the result port
       * main sends with this id (`RESULT_PORT_EVENT`), and the result carries none.
       */
      streamId?: string;
      /** True when the user explicitly confirmed a dangerous command (`ECONFIRM`). */
      confirmed?: boolean;
      /** What the user wrote, with its parameter values, when `sql` holds the driver's placeholders: the history keeps this. */
      writtenSql?: string;
    };
    res: QueryResult & {
      /** Present when the worker refused the run with `ECONFIRM`; carries the reason to show the user. */
      confirmationRequired?: string;
      /** Present when a stopped run of a query tab may still be going on the server; carries what to say about it. */
      stopUnconfirmed?: string;
      /** Present when a stopped run of a query tab may have made changes that stay; carries what is known about them. */
      stoppedPartway?: string;
    };
  };
  'query:scan-file': { req: { connectionId: string; filePath: string }; res: RunFileScan };
  'query:execute-file': {
    req: { connectionId: string; filePath: string; database?: string; options?: RunFileOptions };
    res: { jobId: string };
  };
  'query:execute-file:cancel': { req: { connectionId: string }; res: void };
  'query:terminate': { req: { connectionId: string }; res: void };
  /** Cancel the one query started with `queryId`; `cancelled` is false when it is unknown or done. */
  'query:cancel': { req: { connectionId: string; queryId: string }; res: { cancelled: boolean } };
  'query:release-session': { req: { connectionId: string; sessionKey: string }; res: void };
  'query:resolve-transaction': {
    req: { connectionId: string; sessionKey: string; commit: boolean };
    res: void;
  };
  'query:plan': {
    req: {
      connectionId: string;
      database?: string;
      sql: string;
      params?: unknown[];
      mode: 'estimated' | 'actual';
      tabId: string;
      paramTypes?: (string | undefined)[];
      /** Unique per run, for `query:cancel`. */
      queryId?: string;
    };
    res: QueryResult;
  };
  'query:history': { req: { connectionId: string }; res: QueryHistoryEntry[] };
  'query:history:clear': { req: { connectionId: string; database?: string }; res: void };

  // Data editing — single row update
  'data:update-row': {
    req: {
      connectionId: string;
      database: string;
      table: string;
      /** PK column→value pairs to build the WHERE clause */
      pkValues: Record<string, unknown>;
      /** Column→value pairs to set in the UPDATE clause */
      columnValues: Record<string, unknown>;
      options?: { seqNo?: number; primaryTerm?: number };
    };
    res: { affectedRows: number };
  };

  // Data editing — batch update (multiple rows at once)
  'data:batch-update': {
    req: {
      connectionId: string;
      updates: Array<{
        database: string;
        table: string;
        pkValues: Record<string, unknown>;
        columnValues: Record<string, unknown>;
        /** What the changed columns held when they were read: the save is refused if the database holds something else now. */
        originalValues?: Record<string, unknown>;
        options?: { seqNo?: number; primaryTerm?: number };
      }>;
    };
    res: {
      affectedRows: number;
      errors: string[];
      results?: Array<{
        success: boolean;
        conflict?: boolean;
        deleted?: boolean;
        error?: string;
        seqNo?: number;
        primaryTerm?: number;
      }>;
    };
  };

  // Data editing — batch delete (one or more rows at once)
  'data:batch-delete': {
    req: {
      connectionId: string;
      deletes: Array<{
        database: string;
        table: string;
        pkValues: Record<string, unknown>;
        options?: { seqNo?: number; primaryTerm?: number };
      }>;
    };
    res: {
      affectedRows: number;
      errors: string[];
      results?: Array<{ success: boolean; conflict?: boolean; deleted?: boolean; error?: string }>;
    };
  };

  // Data editing — everything pending in a relational grid, in one transaction. Refused as a whole when one change fails.
  'data:save-rows': {
    req: {
      connectionId: string;
      updates?: Array<{
        database: string;
        table: string;
        pkValues: Record<string, unknown>;
        columnValues: Record<string, unknown>;
        /** What the changed columns held when they were read: the save is refused if the database holds something else now. */
        originalValues?: Record<string, unknown>;
      }>;
      deletes?: Array<{ database: string; table: string; pkValues: Record<string, unknown> }>;
      inserts?: Array<{ database: string; table: string; columnValues: Record<string, unknown> }>;
    };
    res: {
      updatedRows: number;
      /** Fewer than asked for when a row was gone already. */
      deletedRows: number;
      /** One per new row, in the order of `inserts`: the row as stored, or its generated key, as far as the engine reports them. */
      insertedRows: Array<{ insertId?: number | string; row?: Record<string, unknown> }>;
    };
  };

  // Data editing — insert a new row with the given column values
  'data:insert-row': {
    req: {
      connectionId: string;
      database: string;
      table: string;
      /** column name → value (undefined columns are omitted, letting DB use defaults) */
      columnValues: Record<string, unknown>;
    };
    res: {
      affectedRows: number;
      insertId?: number | string;
      seqNo?: number;
      primaryTerm?: number;
      /** What the server stored that the request did not say, by column name. */
      row?: Record<string, unknown>;
    };
  };

  // AI
  // Pushes to the asking window during `ai:chat` (not invoke channels, so not listed here); each carries the
  // `chatId` of its chat: `ai:progress` ({ step }), `ai:text` ({ chunk }), `ai:context-usage` ({ usage }).
  'ai:chat': {
    req: {
      /** The chat this turn belongs to (made by the window; several chats can work at once). */
      chatId: string;
      /** `policy`: the data policy an assistant message was produced under (from its saved turn meta). */
      messages: { role: 'user' | 'assistant'; content: string; policy?: AIDataPolicy }[];
      schema?: { table: string; columns: ColumnInfo[] }[];
      dialect?: string;
      appContext?: AIAppContext;
      /** Connection ID used for on-demand schema column fetching */
      connectionId?: string;
      /** Database name used for on-demand schema column fetching */
      database?: string;
    };
    res: AIChatResult;
  };
  'ai:get-settings': { req: void; res: AISettings };
  'ai:save-settings': { req: Partial<AISettings>; res: void };
  'ai:get-models': {
    req: {
      provider: AIProvider;
      baseUrl: string;
      apiKey?: string;
      auth?: AIAuthMethod;
      authProfile?: string;
    };
    res: string[];
  };
  'ai:test-connection': {
    req: {
      provider: AIProvider;
      baseUrl: string;
      apiKey?: string;
      auth?: AIAuthMethod;
      authProfile?: string;
    };
    res: AIConnectionTestResult;
  };
  /** Is the vendor CLI installed and signed in? Reports no token. */
  'ai:auth-status': { req: { cli: AICliKind; profile?: string }; res: AICliStatus };
  /** Run the vendor CLI's own sign-in (opens the browser) and report the status afterwards. */
  'ai:auth-login': { req: { cli: AICliKind; profile?: string }; res: AICliStatus };
  /** Stop one chat's turn (the window's other chats keep working). */
  'ai:cancel-chat': { req: { chatId: string }; res: void };
  /**
   * The renderer's answer to an `ai:client-actions` push: how each proposed action ended, in order.
   * Accepted only from the window the turn belongs to, once per call.
   */
  'ai:client-actions-result': {
    req: { chatId: string; callId: string; outcomes: AIActionOutcome[] };
    res: void;
  };

  /**
   * The user's answer to an `ai:approval-request` push (the policy gate wants a person to approve a
   * change). Accepted only from the window the turn belongs to, once per call. For a destructive
   * change on production, main checks `typedName` against the connection's name itself.
   */
  'ai:approval-result': { req: ChatScoped<AIApprovalResult>; res: void };
  /** The user's answers to an `ai:present` push (choice / confirm / form blocks), or a dismissal. */
  'ai:present-result': { req: ChatScoped<AIPresentResult>; res: void };
  /** The assistant's audit trail, newest first (local only). */
  'ai:audit-list': {
    req: { connectionId?: string; limit?: number; before?: string };
    res: AIAuditEntry[];
  };

  // AI Session History (darang.db)
  /**
   * The window's answer to an `ai:client-read` push (the assistant asked what is open, or what a
   * tab holds). Accepted only from the window the turn belongs to, once per call.
   */
  'ai:client-read-result': {
    req: { chatId: string; callId: string; reply: AIAppReadReply };
    res: void;
  };
  'ai:list-sessions': {
    /**
     * `all`: every chat the account may see, whatever connection it belongs to (the Saved Chats list).
     * Otherwise the chats of `connectionId`, or those with no connection when it is absent.
     */
    req: { connectionId?: string; all?: boolean };
    res: {
      id: string;
      connectionId?: string;
      name: string;
      createdAt: string;
      updatedAt: string;
    }[];
  };
  'ai:get-session-messages': {
    req: { sessionId: string };
    res: {
      id: string;
      role: 'user' | 'assistant';
      text: string;
      sql?: string;
      actions?: string;
      clarifyQuestions?: string;
      clarificationAnswers?: string;
      createdAt: string;
      /** Wall-clock time the turn took, when it was recorded. */
      durationMs?: number;
      /** Token usage as a JSON string, when the provider reported any. */
      tokens?: string;
      /** Per-action resolution state as a JSON array, parallel to `actions`. */
      actionStatuses?: string;
      /** Who answered and under which data policy (older rows hold a full trajectory here). */
      turnMeta?: AITurnMeta;
      /**
       * The blocks the message showed, re-validated by main: JSON of `AIBlock[]`, or of
       * `{ blocks: AIBlock[]; answers: AIBlockAnswer[] }` when the user answered some. Absent for older rows.
       */
      blocks?: string;
    }[];
  };
  'ai:create-session': {
    req: { name: string; connectionId?: string };
    res: { id: string; connectionId?: string; name: string; createdAt: string; updatedAt: string };
  };
  'ai:save-message': {
    req: {
      sessionId: string;
      role: 'user' | 'assistant';
      text: string;
      sql?: string;
      actions?: string;
      clarifyQuestions?: string;
      clarificationAnswers?: string;
      /** JSON of the blocks the turn showed (AIBlock[]) with the answers given, so a reload shows them. */
      blocks?: string;
      durationMs?: number;
      usage?: AITokenUsage;
      turnMeta?: AITurnMeta;
    };
    res: { id: string };
  };
  'ai:update-message-clarification': {
    req: { messageId: string; clarificationAnswers?: Record<string, string> };
    res: void;
  };
  'ai:update-message-action-statuses': {
    /** `actionStatuses` is a JSON array (`ActionStatus[]`), parallel to the message's `actions`. */
    req: { messageId: string; actionStatuses: string };
    res: void;
  };
  'ai:delete-session': {
    req: { sessionId: string };
    res: void;
  };
  'ai:update-session-name': {
    req: { sessionId: string; name: string };
    res: void;
  };

  // AI Action Approvals ("don't ask again" grants, per connection)
  'ai:list-approvals': {
    req: void;
    res: Array<{ connectionId: string; actionKey: string; grantedAt: string }>;
  };
  'ai:grant-approval': {
    req: { connectionId: string; actionKey: string };
    res: void;
  };
  'ai:revoke-approval': {
    req: { connectionId: string; actionKey: string };
    res: void;
  };

  // File system
  'file:show-save-dialog': {
    req: { defaultPath?: string; filters?: { name: string; extensions: string[] }[] };
    res: string | undefined;
  };
  'file:show-open-dialog': {
    req: { defaultPath?: string; filters?: { name: string; extensions: string[] }[] };
    res: string | undefined;
  };
  'file:read': {
    req: { filePath: string };
    res: string;
  };
  'file:write': {
    req: { filePath: string; content: string | Uint8Array };
    res: void;
  };
  /** Whether writing there would replace a file; a folder is not one. */
  'file:exists': {
    req: { filePath: string };
    res: boolean;
  };
  'file:open-path': {
    req: { filePath: string };
    res: void;
  };
  'file:rename': {
    req: { oldPath: string; newPath: string };
    res: void;
  };
  'doc:save-output-cache': {
    req: { cloudDocumentId: string; content: string };
    res: void;
  };
  'doc:load-output-cache': {
    req: { cloudDocumentId: string };
    res: string;
  };
  /** `unsaved`: the staged edits that closing would throw away, in words; main asks before it closes over them. */
  'app:flush-complete': {
    req: { requestId: string; ok: boolean; error?: string; unsaved?: string };
    res: void;
  };

  // Clipboard
  'clipboard:write-text': {
    req: { text: string };
    res: void;
  };

  // Auto-updater
  'updater:check': { req: void; res: void };
  'updater:download': { req: void; res: void };
  'updater:install': { req: void; res: void };

  // Authentication
  'auth:get-token': { req: void; res: string | null };
  'auth:save-token': { req: { token: string; refresh?: string | null }; res: void };
  'auth:delete-token': { req: void; res: void };
  'auth:get-user-profile': { req: void; res: UserProfile | null };
  /**
   * The boot-time read: the cached profile immediately if one exists, with a
   * refresh kicked off in the background — never waits on the network the way
   * `auth:get-user-profile` does. Only for the initial app-launch read; a
   * fresh sign-in still wants the unconditional network fetch, since the
   * cache may hold a different account's profile or none at all.
   */
  'auth:get-user-profile-fast': { req: void; res: UserProfile | null };
  'auth:login': { req: void; res: void };
  'auth:has-secret-key': { req: void; res: boolean };
  'auth:get-secret-key': { req: void; res: string | null };
  'auth:get-key-status': { req: void; res: MasterKeyStatus };
  /** Adopts the key only if it matches the stored ciphertext; `false` when it does not. */
  'auth:set-secret-key': { req: { key: string }; res: boolean };
  'auth:change-secret-key': { req: { newKey: string }; res: void };
  /** Forgot-key recovery: destroys everything sealed under the lost key. */
  'auth:reset-secret-key': { req: { newKey: string }; res: { deletedConnections: number } };
  /** Destroys everything sealed under the key, then the key itself. */
  'auth:delete-secret-key': { req: void; res: { deletedConnections: number } };

  // Cloud Documents
  'doc:list': { req: void; res: CloudDocument[] };
  'doc:create': {
    req: {
      id?: string;
      name: string;
      type: CloudDocument['type'];
      content?: string;
      connectionId?: string;
      database?: string;
    };
    res: CloudDocument;
  };
  'doc:update': {
    req: {
      id: string;
      name?: string;
      content?: string;
      connectionId?: string;
      database?: string;
      /** The text a tab last loaded or saved, from one that keeps its own text across restarts. */
      baseContent?: string;
    };
    res: CloudDocument;
  };
  /** Every document open in a tab that never reloads: sync leaves its saved text alone until the tab closes. */
  'doc:set-held': { req: { ids: string[] }; res: void };
  /** `updatedAt` of the documents the window now holds, so a save from a version sync has replaced is merged, not lost. */
  'doc:set-versions': { req: { versions: Record<string, string> }; res: void };
  'doc:delete': { req: { id: string }; res: { success: boolean } };

  // Sync with an account (optional: a workspace works signed out)
  'sync:get-status': { req: void; res: SyncStatus };
  /** What merging this workspace with the signed-in account would do. Reads the account; changes nothing. */
  'sync:plan-merge': { req: void; res: MergePlan };
  /** Merges after the user said yes. `cloudKey` is the account's master key when the plan asked for it. */
  'sync:apply-merge': { req: { cloudKey?: string }; res: MergeResult };
  /** Another account signed in and has a workspace here: switch to it. The window then reloads. */
  'sync:switch-to-own-workspace': { req: void; res: void };
  'sync:pause': { req: void; res: void };
  'sync:resume': { req: void; res: void };

  // Devices the account is signed in on
  'device:list': { req: void; res: DeviceList };
  'device:rename': { req: { id: string; name: string }; res: void };
  /** Removing a device signs it out of the account; its data stays on that machine. */
  'device:remove': { req: { id: string }; res: void };

  // The anonymous count of installs and extensions in use
  'usage:get-status': { req: void; res: UsageStatus };
  'usage:set-enabled': { req: { enabled: boolean }; res: UsageStatus };
  /** The tab in front belongs to these extensions. */
  'usage:extensions-used': { req: { ids: string[] }; res: void };

  // Workspace Sessions
  'session:get': { req: void; res: CloudSessionSnapshot };
  'session:save': { req: { sessionData: CloudSessionSnapshot }; res: void };
  'session:save-tabs': {
    req: { connectionId: string; databaseName: string; sessionData: TabSessionSnapshot };
    res: { success: boolean };
  };
  'session:load-tabs': {
    req: { connectionId: string; databaseName: string };
    res: TabSessionSnapshot | null;
  };
  // Temporary output cache for unsaved query / browse-table tabs
  'session:save-temp-output': {
    req: { tabId: string; resultData: string };
    res: { success: boolean };
  };
  'session:load-temp-output': { req: { tabId: string }; res: string | null };
  'session:clear-temp-output': { req: { tabId: string }; res: { success: boolean } };
  // Column width preferences — persisted to the local database, not synced to cloud
  'session:save-column-widths': {
    req: { tableKey: string; widths: string };
    res: { success: boolean };
  };
  'session:load-all-column-widths': { req: void; res: Record<string, Record<string, number>> };

  // Database / Table Export (runs in the pooled job worker, A4)
  'export:run': {
    req: ExportRunRequest;
    res: { jobId: string };
  };
  // A database engine reading a CSV / Parquet / JSON file itself (`read_csv`, `read_parquet`, `read_json`)
  'import:native': {
    req: { connectionId: string } & NativeImportRequest;
    res: NativeImportResult;
  };
  // Engine's own file export (`COPY … TO` Parquet/CSV/JSON, `EXPORT DATABASE`)
  'export:native': {
    req: { connectionId: string } & NativeExportRequest;
    res: NativeExportResult;
  };

  // Database backup (mirror)
  'backup:job-list': { req: void; res: BackupJobView[] };
  'backup:job-save': { req: BackupJobInput; res: BackupJobView };
  'backup:job-delete': { req: { id: string }; res: void };
  /** The databases on a connection, for the source picker. */
  'backup:list-databases': { req: { connectionId: string }; res: string[] };
  /** `checkId` names the check so the window can follow its steps on `backup:check-progress`. */
  'backup:preflight': {
    req: {
      sourceConnectionId: string;
      targetConnectionId: string;
      database: string;
      checkId?: string;
    };
    res: BackupPreflightResult;
  };
  /** Pins the destination as a mirror. `typedName` must equal the database name when it already holds objects. */
  /**
   * `fromCheck` is the `checkId` of a `backup:preflight` made a moment ago: the confirmation is judged by what that check found
   * instead of reading the servers again (one that is too old is refused, so the window checks again). Without it the servers are
   * read now, and `checkId` names that check so its steps can be followed.
   */
  'backup:confirm-target': {
    req: { jobId: string; typedName: string; checkId?: string; fromCheck?: string };
    res: BackupJobView;
  };
  /** `allowLargeDrop` is the answer to a drop-guard stop the user has read. */
  /** `scheduled` marks a run the user started from the "backup is due" prompt. */
  'backup:run': {
    req: { jobId: string; allowLargeDrop?: boolean; scheduled?: boolean };
    res: BackupRunSummary;
  };
  'backup:cancel': { req: { jobId: string }; res: void };
  /** "Skip this time": the next offer is one interval from now. */
  'backup:skip-due': { req: { jobId: string }; res: void };
  'backup:run-list': { req: { jobId: string; limit?: number }; res: BackupRunDetail[] };

  // ERD feature
  'schema:erd-load': {
    req: { connectionId: string; database: string; schema?: string };
    res: {
      data: ErdTableData[];
      cachedAt: string | null;
      fromCache: boolean;
      savedPositions: ErdNodePosition[];
    };
  };
  'schema:erd-refresh': {
    req: { connectionId: string; database: string; schema?: string };
    res: {
      data: ErdTableData[];
      cachedAt: string;
      savedPositions: ErdNodePosition[];
    };
  };
  'schema:erd-save-positions': {
    req: {
      connectionId: string;
      database: string;
      schema?: string;
      positions: ErdNodePosition[];
    };
    res: void;
  };
  'database-file:backup': {
    req: { connectionId: string; destPath: string; database?: string };
    res: void;
  };
  'database-file:attach': {
    req: { connectionId: string; alias: string; filePath: string };
    res: void;
  };
  'database-file:detach': {
    req: { connectionId: string; alias: string };
    res: void;
  };
  'data:import-file': {
    req: {
      connectionId: string;
      database: string;
      filePath: string;
      tableName: string;
      /** `create` builds a new all-TEXT table first; `append` inserts into an existing one. */
      mode: 'create' | 'append';
      /** CSV/TSV field delimiter — ignored for `.json`. */
      delimiter?: string;
      /** Schema qualifier of a file database (`main` or an attached alias) for the target table. */
      schema?: string;
    };
    res: { jobId: string };
  };
  /**
   * Appends rows the window holds to an existing table, through a private file that is gone when the job ends. A column
   * the table does not have is refused. Text keeps a number's digits: the column's type decides what is stored.
   */
  'data:import-rows': {
    req: {
      connectionId: string;
      database: string;
      schema?: string;
      tableName: string;
      columns: string[];
      /** Each row aligned to `columns`. */
      rows: ImportCell[][];
    };
    res: { jobId: string };
  };
  /** Cancel a running background job (A4) by its `jobId`. */
  'job:cancel': {
    req: { jobId: string };
    res: { cancelled: boolean };
  };
}

export type IpcChannel = keyof IpcChannels;
export type IpcRequest<C extends IpcChannel> = IpcChannels[C]['req'];
export type IpcResponse<C extends IpcChannel> = IpcChannels[C]['res'];
