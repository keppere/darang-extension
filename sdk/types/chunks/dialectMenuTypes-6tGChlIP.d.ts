import { TableInfo, FunctionDefinition } from '@shared/types/query.types';
import { QueryMode } from '@host/shared/dialects/queryExecution';
import { M as MenuItem } from './ContextMenu-DW4G4bQB.js';
import React__default from 'react';
import * as zustand from 'zustand';
import { b as TabsStore, E as EditorTab } from './tabs.types-D9MdsUk5.js';
import './core-DaT2Tqrl.js';
import { ConnectionConfig as ConnectionConfig$1, ConnectionState } from '@shared/types/connection.types';
import { MasterKeyStatus } from '@shared/types/ipc.types';
import { CloudDocument, FolderTreeData, DocumentKind } from '@shared/types/document.types';
import { u as useDialogStore } from './dialog.store-DGLxmLPr.js';

declare const useTabsStore: zustand.UseBoundStore<zustand.StoreApi<TabsStore>>;

interface ConnectionsStore {
    configs: ConnectionConfig$1[];
    /** `loadConfigs` has answered once: before that an empty `configs` means "not known yet", not "none". */
    configsLoaded: boolean;
    states: Record<string, ConnectionState>;
    activeConnectionId: string | null;
    decryptionRequired: boolean;
    hasSecretKey: boolean;
    masterKeyStatus: MasterKeyStatus | null;
    /** Bumped whenever the master key is set, changed, reset or deleted. */
    keyRevision: number;
    databasesInUsed: Array<{
        connectionId: string;
        databaseName: string;
    }>;
    activeDatabase: {
        connectionId: string;
        databaseName: string;
    } | null;
    /**
     * The workspace was restored from the last run and nothing in it has been
     * asked for yet, so every session is held closed.
     *
     * Relaunching is not a request to open a database. A restored session shows
     * its tabs and its structure from the local index, and dials its server only
     * once the user focuses it — the same on-demand rule `ensureConnected` and
     * the navigator already follow.
     *
     * Cleared by the three things that mean "the user asked for a session":
     * `useDatabase` (every route into a database, the sidebar's session row
     * among them), `setActiveTab` (every route that focuses a session's tab),
     * and `ensureConnected` (every action that needs the server, running a query
     * included). Each of those is a dependency of `useDatabaseAutoConnect`'s
     * effect or writes one, so clearing it is what dials.
     */
    resumedOffline: boolean;
    /**
     * `restoreOpenSessions` hasn't reached a decision yet — still `true` while
     * it's waiting on configs to load or the master key to unlock, and flipped
     * to `false` the moment it either restores a session or confirms there is
     * none to restore.
     *
     * Exists for `tabs.store.ts`'s own boot-time restore: the workspace's tabs
     * (the explorer, standalone documents) load independently of any database
     * session and used to decide their own focus the instant they loaded,
     * which is almost always before this store has even started deciding
     * whether a *real* session is about to reclaim that focus — a race the
     * workspace load, being one plain IPC call, reliably won. Read this flag
     * instead of `activeDatabase`/`resumedOffline` alone so "don't know yet"
     * isn't mistaken for "nothing to restore".
     */
    sessionRestorePending: boolean;
    loadConfigs: () => Promise<void>;
    /** Reads the items of every extension kind again. One of them alone can show that the master key does not fit. */
    loadKindItems: () => Promise<void>;
    /** Activates the dialect packs the saved connections need that are not active yet (after a live install too). */
    activateSavedDialects: () => Promise<void>;
    /**
     * Marks disconnected the sessions whose dialect is no longer installed. Main closes them when an extension is turned
     * off or uninstalled live, without telling the window.
     */
    forgetSessionsOfMissingDialects: () => void;
    refreshMasterKeyStatus: () => Promise<void>;
    setSecretKey: (key: string) => Promise<boolean>;
    changeSecretKey: (key: string) => Promise<boolean>;
    resetSecretKey: (key: string) => Promise<number>;
    deleteSecretKey: () => Promise<number>;
    addConnection: (config: ConnectionConfig$1) => Promise<void>;
    updateConnection: (config: ConnectionConfig$1) => Promise<void>;
    updateConnections: (configs: ConnectionConfig$1[]) => Promise<void>;
    removeConnection: (id: string) => Promise<void>;
    /** `isResaved`: the connection was just saved, so the main process has to look whether the open session still fits. */
    connect: (id: string, password?: string, skipSetActive?: boolean, isResaved?: boolean) => Promise<ConnectionState>;
    disconnect: (id: string) => Promise<void>;
    setActive: (id: string | null) => void;
    useDatabase: (connectionId: string, databaseName: string) => void;
    /**
     * Drop one connection+database pair from the workspace.
     *
     * The sidebar lists a row per pair, so closing a row closes exactly that
     * database rather than the whole connection. When the pair was the
     * connection's last one there is nothing left to keep the session open for,
     * so the connection is disconnected too.
     */
    closeDatabase: (connectionId: string, databaseName: string) => Promise<void>;
    /**
     * Put the sessions the workspace had open when it was last closed back into
     * it, every one of them closed. A no-op after the first call of a run, and
     * after anything has been opened by hand.
     */
    restoreOpenSessions: () => void;
    disconnectAll: () => Promise<void>;
    markConnectionLost: (id: string, message: string) => void;
    markConnectionAlive: (id: string) => void;
}
declare const useConnectionsStore: zustand.UseBoundStore<zustand.StoreApi<ConnectionsStore>>;

interface CloudStore {
    documents: CloudDocument[];
    folderTree: FolderTreeData | null;
    sortOrders: Record<string, number>;
    loading: boolean;
    hasLoaded: boolean;
    error: string | null;
    loadDocuments: () => Promise<void>;
    createDocument: (name: string, type: CloudDocument['type'], content?: string, connectionId?: string, database?: string) => Promise<CloudDocument | null>;
    updateDocument: (id: string, name?: string, content?: string, connectionId?: string, database?: string) => Promise<void>;
    deleteDocument: (id: string) => Promise<void>;
    createFolder: (name: string, parentId: string | null, kind?: DocumentKind) => Promise<void>;
    renameFolder: (id: string, name: string) => Promise<void>;
    deleteFolder: (id: string) => Promise<void>;
    moveDocument: (docId: string, targetFolderId: string | null) => Promise<void>;
    moveFolder: (folderId: string, targetFolderId: string | null) => Promise<void>;
    assignDocumentWorkspace: (docId: string) => Promise<void>;
    saveSortOrders: (orders: Record<string, number>) => Promise<void>;
}
declare const useCloudStore: zustand.UseBoundStore<zustand.StoreApi<CloudStore>>;

interface ExportModalPayload {
    connectionId: string;
    databaseName: string;
    /** With `itemType`: export this one object instead of the whole database. */
    itemName?: string;
    itemType?: 'table' | 'view' | 'materialized_view' | 'trigger' | 'event';
    itemSchema?: string;
}
interface CreateDatabaseModalPayload {
    connectionId: string;
    /** Called with the server's database list once the new database exists (the welcome card keeps its own copy). */
    onCreated?: (databases: string[]) => void;
}
interface RenameDatabaseModalPayload {
    connectionId: string;
    database: string;
}
interface DropSequenceModalPayload {
    connectionId: string;
    database: string;
    schema?: string;
    seqName: string;
}
interface RunSqlFileModalPayload {
    filePath: string;
    connectionId?: string;
    database?: string;
    /** Pin the target to `connectionId` / `database`, so a destructive script can't be re-aimed. */
    lockTarget?: boolean;
}
interface GridExportModalPayload {
    tabId: string;
    /** Display indices (sorted order) of the rows to export; empty exports from the grid's own selection rules. */
    rowIndices: number[];
}
interface GridRowDetailsModalPayload {
    tabId: string;
    /** Display index (sorted order), the same index the grid's context menu reports. */
    rowIndex: number;
}
interface GridVisualizeModalPayload {
    tabId: string;
}
/** Every modal id with the payload it takes. */
interface ModalPayloads {
    export: ExportModalPayload;
    'create-database': CreateDatabaseModalPayload;
    'rename-database': RenameDatabaseModalPayload;
    'drop-sequence': DropSequenceModalPayload;
    'run-sql-file': RunSqlFileModalPayload;
    'grid-export': GridExportModalPayload;
    'grid-row-details': GridRowDetailsModalPayload;
    'grid-visualize': GridVisualizeModalPayload;
}
type ModalId = keyof ModalPayloads;

/**
 * Every action Darang offers on a database object, in one place.
 *
 * This was the body of `useDatabaseTreeContextMenu`'s `handleContextMenu`, which
 * meant the fifty-odd Create / Edit / Drop / Export / Import / Vacuum actions
 * were reachable only by right-clicking a row of the explorer tree. The
 * navigator replaces that tree, and the same actions have to be offered from
 * the address panel, from listing rows and from object tab headers — so the
 * menu is built by a pure function over an explicit dependency object, and the
 * tree becomes just its first caller.
 *
 * Deliberately not a hook: nothing here may depend on React state or on where
 * it is rendered from.
 */
type StateSetter<T> = React__default.Dispatch<React__default.SetStateAction<T>>;
/** What the per-schema caches are filtered by: every kind has a name, routines also their argument types, triggers their table. */
interface NamedEntry {
    name: string;
    table?: string;
    argTypes?: string;
}
type ConnectionConfig = ReturnType<typeof useConnectionsStore.getState>['configs'][number];
/**
 * Everything the actions need in order to run.
 *
 * Passed in rather than closed over, so the same menu can be built from any
 * surface. Callers that cannot supply an action simply will not offer it.
 */
interface ObjectMenuDeps {
    dialog: ReturnType<typeof useDialogStore.getState>;
    cloudStore: ReturnType<typeof useCloudStore.getState>;
    tabs: EditorTab[];
    connectionId: string;
    config?: ConnectionConfig;
    activeTabId: string | null;
    openTab: ReturnType<typeof useTabsStore.getState>['openTab'];
    refreshDatabase: (db: string) => Promise<void>;
    loadSchemaData: (db: string, schema: string) => Promise<void>;
    handleTableClick: (db: string, tableName: string, schema?: string) => Promise<void>;
    handleEditTrigger: (db: string, name: string, schema?: string, table?: string) => Promise<void>;
    handleEditSequence: (db: string, name: string, schema?: string) => Promise<void>;
    handleEditEvent: (db: string, name: string) => Promise<void>;
    handleEditFunction: (db: string, name: string, schema?: string, argTypes?: string) => Promise<void>;
    handleEditMaterializedView: (db: string, name: string, schema?: string) => Promise<void>;
    handleEditProcedure: (db: string, name: string, schema?: string, argTypes?: string) => Promise<void>;
    handleCreateProcedure: (db: string, schema?: string) => void;
    handleCreateFunction: (db: string, schema?: string) => void;
    dropRoutine: (kind: 'f' | 'p', db: string, schema: string | undefined, name: string, argTypes?: string) => Promise<void>;
    handleCreateCloudDoc: (type: 'query', db: string) => Promise<void>;
    handleCreateEnumType: (db: string, schema?: string) => void;
    handleEditEnumType: (db: string, name: string, schema?: string) => void;
    handleCreateCompositeType: (db: string, schema?: string) => void;
    handleEditCompositeType: (db: string, name: string, schema?: string) => Promise<void>;
    handleViewDomain: (db: string, name: string, schema?: string) => void;
    openStoredDdl: (db: string, name: string) => Promise<void>;
    attachedSchemaFor: (db: string) => string;
    setDatabases: StateSetter<string[]>;
    tablesData: Record<string, TableInfo[]>;
    setTablesData: StateSetter<Record<string, TableInfo[]>>;
    setTriggersData: StateSetter<Record<string, NamedEntry[]>>;
    setEventsData: StateSetter<Record<string, NamedEntry[]>>;
    setSchemaExpandedStates: StateSetter<Record<string, boolean>>;
    setFunctionsData: StateSetter<Record<string, NamedEntry[]>>;
    setProceduresData: StateSetter<Record<string, NamedEntry[]>>;
    setSequencesData: StateSetter<Record<string, NamedEntry[]>>;
    setEnumTypesData: StateSetter<Record<string, NamedEntry[]>>;
    setCompositeTypesData: StateSetter<Record<string, NamedEntry[]>>;
    setDomainsData: StateSetter<Record<string, NamedEntry[]>>;
    /** Opens a form modal (`modal.store`): the same call the assistant makes. */
    openModal: <K extends ModalId>(id: K, payload: ModalPayloads[K]) => void;
}

/** A menu item that opens a query tab with a statement already written in it. */
interface QueryAction {
    label: string;
    tabTitle: string;
    sql: string;
    /** Optional non-SQL query mode for dialect-specific request tabs. */
    queryMode?: QueryMode;
    /** Opens as a tab that runs at once and shows its result. */
    opensAsBrowseTab?: boolean;
}
interface TableMenuContext {
    database: string;
    schema: string | undefined;
    itemName: string;
    /** The schema statements run against: `main`, or the alias of an ATTACH-ed database. */
    statementSchema: string;
    tableInfo: TableInfo | undefined;
}
interface TableDropDescription {
    /** The title of the question: `Delete Alias`. */
    label: string;
    /** What it is, in lower case: `alias`. */
    kind: string;
    consequence: string;
}
interface TableMenuStrategy {
    /** Items right after Open (for a search engine: the index mapping and settings). */
    inspectActions(context: TableMenuContext): QueryAction[];
    /** The Maintenance submenu; none when empty. */
    maintenanceActions(context: TableMenuContext): QueryAction[];
    /** Whether the table and view menus offer View DDL, read from the catalog's stored definition. */
    hasViewDdl: boolean;
    /** How the confirmation to drop a table names it. `database` is the schema where the table has one. */
    qualifiedName(database: string, itemName: string): string;
    /** What dropping this one does, when the list of tables also has objects of another kind (an alias). */
    describeDrop?(table: TableInfo): TableDropDescription | undefined;
    /** The pack's own items for a table or view it manages itself (`managesOwnTables`). */
    ownItems?(context: OwnItemsContext): OwnMenuItems;
}
interface OwnItemsContext {
    deps: ObjectMenuDeps;
    kind: 'table' | 'view';
    database: string;
    itemName: string;
}
interface OwnMenuItems {
    /** Right after Open. */
    actions: MenuItem[];
    /** Where the host's own Export is: the pack's import and export. */
    transfers?: MenuItem[];
    /** Last, behind a divider: what renames or drops the object. */
    changes: MenuItem[];
}
/** What a database menu is built from, besides the deps every object menu shares. */
interface DatabaseMenuContext {
    deps: ObjectMenuDeps;
    database: string;
    isReadOnly: boolean;
    readOnlySuffix: string;
}
interface RoutineCallContext {
    connectionId: string;
    database: string;
    schema: string | undefined;
    name: string;
    /** The argument list the tree row carries; absent when the menu was opened without it. */
    argTypes: string | undefined;
}
interface RoutineCall {
    /** The tab title prefix: `Call: name`, `Exec: name`. */
    verb: string;
    sql(context: RoutineCallContext, qualifiedName: string): Promise<string>;
}
type RoutineKind = 'function' | 'procedure';
interface RoutineTemplate {
    /** The schema the new routine is created in and its editor tab opens on. */
    schema: string | undefined;
    definition: FunctionDefinition;
}
type RoutineTemplates = Record<RoutineKind, (db: string, schema: string | undefined) => RoutineTemplate>;
declare const NO_ACTIONS: () => QueryAction[];
declare const databaseQualified: (database: string, itemName: string) => string;
declare const callWithPlaceholders: RoutineCall;

export { NO_ACTIONS as N, callWithPlaceholders as c, databaseQualified as d };
export type { DatabaseMenuContext as D, OwnItemsContext as O, QueryAction as Q, RoutineCall as R, TableMenuStrategy as T, OwnMenuItems as a, RoutineTemplates as b };
