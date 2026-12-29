import { ColumnDefinition, IndexDefinition, ForeignKeyDefinition, CheckConstraintDefinition, ExclusionConstraintDefinition, EventDefinition, QueryResult, EditabilityContext, CellEdit, RowDelete, PendingInsert, ParameterInput, TableDefinition, ViewDefinition, TriggerDefinition, FunctionDefinition, SequenceDefinition, EnumTypeInfo, CompositeTypeInfo, FieldInfo } from '@shared/types/query.types';
import { DialectId } from '@shared/types/connection.types';
import { QueryMode } from '@host/shared/dialects/queryExecution';
import { DocumentKind } from '@shared/types/document.types';
import { NormalizedPlanNode } from '@shared/types/planDiff.types';
import { ExtensionTabState, UnrestorableTabRecord, TabPayloads, ExtensionTabKind } from '@host/renderer/tabKinds';

interface PlanBaseline {
    sql: string;
    dialect: DialectId;
    connectionId: string;
    rawPlan: string;
    normalized: NormalizedPlanNode;
    pinnedAt: number;
}
interface SelectionStats {
    sum: number | null;
    avg: number | null;
    min: number | string | null;
    max: number | string | null;
    count: number;
    countNumbers: number;
    countEmpty: number;
}
interface TriggerEditorDraft {
    name: string;
    timing: string;
    event: string;
    /** T-SQL: every event the trigger fires on (see `event` for the first). */
    events?: string[];
    table: string;
    body: string;
    level?: 'ROW' | 'STATEMENT';
    condition?: string;
    definer?: string;
    created?: string;
    actionOrder?: number;
    sqlMode?: string;
    orderType?: 'FOLLOWS' | 'PRECEDES' | 'DEFAULT';
    orderAnchor?: string;
}
interface EventEditorDraft {
    name: string;
    type: EventDefinition['type'];
    status: EventDefinition['status'];
    executeAt: string;
    intervalValue: string;
    intervalField: string;
    starts: string;
    ends: string;
    timezone: string;
    onCompletion: EventDefinition['onCompletion'];
    comment: string;
    body: string;
    definer: string;
}
interface ColumnRow extends ColumnDefinition {
    _id: string;
}
interface TableEditorDraft {
    tableName: string;
    engine: string;
    charset: string;
    collation: string;
    tableComment: string;
    columns: ColumnRow[];
    indexes: IndexDefinition[];
    foreignKeys: ForeignKeyDefinition[];
    checks: CheckConstraintDefinition[];
    exclusions: ExclusionConstraintDefinition[];
    partitionBy: string;
    rowFormat: 'DYNAMIC' | 'FIXED' | 'COMPRESSED' | 'REDUNDANT' | 'COMPACT' | 'PAGE';
    autoIncrementStart: string;
    withoutRowid: boolean;
    strict: boolean;
    activeTab: 'columns' | 'indexes' | 'foreignKeys' | 'checks' | 'exclusions' | 'partitions' | 'rls' | 'preview';
}
/** Where a run of a tab's text failed, for the mark in the editor. */
interface FailedStatement {
    /** The statement as it was run, and where it starts in the text of the tab. */
    text: string;
    offset: number;
    reason: string;
}
interface EditorTab {
    id: string;
    title: string;
    connectionId: string;
    database?: string;
    sql: string;
    originalUserSql?: string;
    activeFormatMode?: 'none' | 'sql' | 'minify' | 'compact';
    queryMode?: QueryMode;
    targetIndex?: string;
    result?: QueryResult;
    isRunning: boolean;
    error?: string;
    /** The statement `error` is about, when it came from running the text of the tab. */
    failedStatement?: FailedStatement;
    isDirty: boolean;
    /**
     * Serialized content as of the last successful save, used to tell whether the
     * tab has since drifted. Undefined means this tab has never been persisted.
     */
    savedContent?: string;
    /** Absolute path to the file on disk if this tab was opened from or saved to a file */
    filePath?: string;
    /** The SQL string that produced the current result. Used for "Load More" pagination */
    originalQuerySql?: string;
    /** Editability context computed by the main process after each SELECT */
    editabilityContext?: EditabilityContext;
    /** Unsaved cell changes — cleared on Save All or Discard All */
    pendingEdits: CellEdit[];
    /** Unsaved row deletions */
    pendingDeletes: RowDelete[];
    /** Unsaved row insertions */
    pendingInserts: PendingInsert[];
    /**
     * Statements from an earlier Save that partly failed and already reached the
     * database. A retry has to skip them: INSERTs are not idempotent, and a DELETE
     * re-run would report 0 affected rows and warn about nothing.
     *
     * Deliberately keyed to the pending entries it came from — an entry only counts
     * while its insert id / delete rowKey is still queued — so a record left behind
     * by a later reset can never suppress a fresh statement.
     */
    appliedSave?: {
        inserts: {
            insertId: string;
            row: Record<string, unknown>;
            index: number;
        }[];
        deleteRowKeys: string[];
    };
    /** Persisted parameter bind values for this tab */
    parameterValues?: Record<string, ParameterInput>;
    /** Current sort configuration */
    sortConfig?: {
        column: string;
        direction: 'ASC' | 'DESC';
        type: 'local' | 'database';
    } | null;
    /** Current selection stats */
    selectionStats?: SelectionStats | null;
    /** User's preferred aggregate type for this tab */
    activeAggregateType?: 'Sum' | 'Avg' | 'Min' | 'Max' | 'Count' | 'Count Numbers' | 'Count Empty';
    /** Cloud document ID if this tab is synced to a cloud document */
    cloudDocumentId?: string;
    /** Cloud document ID of the parent document this nested document was opened from, used for breadcrumb disambiguation. */
    viaParentDocId?: string;
    /** Multi-query results data */
    results?: QueryResult[];
    /** Currently selected result tab index */
    activeResultIndex?: number;
    /** SQL Server: indicates whether a transaction is currently open on the pinned session for this tab */
    openTransaction?: boolean;
    /** The tab's kind and payload (`tabKindRegistry`); absent only on an `unrestorable` tab. */
    extension?: ExtensionTabState;
    /** Raw stored tab record kept verbatim when an extension tab kind is not registered in this build. */
    unrestorable?: UnrestorableTabRecord;
    /** If true, the tab's result cache has been loaded from disk */
    cacheLoaded?: boolean;
    editorHeight?: number;
    /**
     * Editor height to restore when the results pane was dragged shut. Set only
     * while the results pane sits at its minimum; running a query consumes it so
     * the results pop back to the layout the user had before collapsing.
     */
    editorHeightBeforeCollapse?: number;
    /**
     * Last-known Monaco view state (cursor, selection, scroll, folds) for the
     * editors in this tab, keyed so one tab can hold several — `'main'` for a
     * query tab, `'body'` for a schema-object editor. Saved when an editor unmounts (a tab falling out of the mounted-tab
     * window, or Monaco being recreated on a theme switch) and replayed when it
     * remounts, so revisiting a cold tab lands the caret where it was left.
     * In-memory only — deliberately absent from `projectTabForPersist`, it is not
     * written to disk.
     *
     * Typed loosely because the tabs store sits on the eager path and must not
     * import monaco; editors cast entries to `monaco.editor.ICodeEditorViewState`.
     */
    editorViewStates?: Record<string, unknown>;
    /** In-memory query plan baseline for comparison — cleared on connection change */
    planBaseline?: PlanBaseline;
}
interface TabsStore {
    tabs: EditorTab[];
    activeTabId: string | null;
    globalQueryCount: number;
    openTab: (connectionId: string, database?: string, sql?: string, title?: string, 
    /** Given, the tab shows this table's rows; omitted, it is a query. */
    table?: TabPayloads['table']) => string;
    restoreAllTabs: () => void;
    restoreCloudSession: () => Promise<void>;
    openCloudDocumentTab: (docId: string, title: string, type: 'query' | DocumentKind, content: string, connectionId?: string, database?: string, mode?: 'view' | 'edit', options?: {
        viaParentDocId?: string;
    }) => string;
    openSchemaTab: (connectionId: string, database: string, mode: 'create' | 'edit', initialDefinition?: TableDefinition, schema?: string) => string;
    openViewEditorTab: (connectionId: string, database: string, mode: 'create' | 'edit', initialDefinition?: ViewDefinition, schema?: string, isMaterialized?: boolean) => string;
    openTriggerEditorTab: (connectionId: string, database: string, mode: 'create' | 'edit', initialDefinition?: TriggerDefinition, schema?: string) => string;
    openEventEditorTab: (connectionId: string, database: string, mode: 'create' | 'edit', initialDefinition?: EventDefinition) => string;
    openFunctionEditorTab: (connectionId: string, database: string, initialDefinition: FunctionDefinition, schema?: string, mode?: 'create') => string;
    openProcedureEditorTab: (connectionId: string, database: string, initialDefinition: FunctionDefinition, schema?: string, mode?: 'create') => string;
    openSequenceEditorTab: (connectionId: string, database: string, mode: 'create' | 'edit', initialDefinition?: SequenceDefinition, schema?: string) => string;
    openEnumEditorTab: (connectionId: string, database: string, mode: 'create' | 'edit', initialDefinition?: EnumTypeInfo, schema?: string) => string;
    openCompositeEditorTab: (connectionId: string, database: string, mode: 'create' | 'edit', initialDefinition?: CompositeTypeInfo, schema?: string) => string;
    openDomainViewerTab: (connectionId: string, database: string, name: string, schema?: string) => string;
    openDatabaseInsightsTab: (connectionId: string, database: string) => string;
    openRolesManagerTab: (connectionId: string, database: string) => string;
    openExtensionsManagerTab: (connectionId: string, database: string) => string;
    openErdTab: (connectionId: string, database: string, schema?: string) => string;
    openLogsQueriesTab: (connectionId: string, database: string) => string;
    /**
     * Make sure the database has its sticky Schema tab, first in its section.
     * Never changes the active tab.
     */
    /**
     * The database's sticky Schema tab, created if it is missing. `null` when "Open the Schema tab when a
     * database opens" is off and the tab does not exist: that setting means no Schema tab is added.
     */
    ensureSchemaBrowserTab: (connectionId: string, database: string) => string | null;
    /** The queries already run against one database — read from the local store, so it needs no connection. */
    openQueryHistoryTab: (connectionId: string, database: string) => string;
    openEventMonitorTab: (connectionId: string, database: string) => string;
    openDevPlaygroundTab: () => string;
    /** Open an extension tab by its registered kind, or focus the open one if singleton. */
    openExtensionTab: <K extends ExtensionTabKind>(kind: K, payload: TabPayloads[K], options?: {
        title?: string;
        filePath?: string;
        connectionId?: string;
        database?: string;
    }) => string;
    /**
     * Remove tabs at once, with no close guard and no question (a caller that already asked, or a sticky tab whose section
     * goes). Focus moves to the last tab left, and Home shows when none is.
     */
    dropTabs: (ids: readonly string[]) => void;
    /** Open the Backup tab, or bring the open one to the front. */
    openBackupTab: () => string;
    /** Rewrite one extension tab's payload (its live session id, its folders). Ignored when the tab is another kind. */
    updateExtensionTabPayload: <K extends ExtensionTabKind>(id: string, kind: K, update: (payload: TabPayloads[K]) => TabPayloads[K]) => void;
    loadTabsForDatabase: (connectionId: string, database?: string) => void;
    closeTab: (id: string) => Promise<void> | void;
    setActiveTab: (id: string) => void;
    focusSession: (connectionId: string, database: string) => void;
    updateTabSQL: (id: string, sql: string, isFormattingChange?: boolean, nextFormatMode?: 'none' | 'sql' | 'minify' | 'compact') => void;
    setTabFilePath: (id: string, filePath: string | undefined) => void;
    setTabCloudDocumentId: (id: string, cloudDocumentId: string) => void;
    setTabSaved: (id: string) => void;
    setTabDirty: (id: string, isDirty: boolean) => void;
    /**
     * Whether the tab has unsaved work.
     *
     * For SQL query tabs this compares the current content against the version
     * that was persisted — the cloud document when there is one, otherwise the
     * last local save — so running a query no longer looks like saving it, and a
     * tab that has been edited back to its saved state reads as clean. Other tab
     * kinds keep their own dirty flag.
     */
    isTabDirty: (id: string) => boolean;
    updateTabOriginalQuerySql: (id: string, sql: string) => void;
    updateTabDatabase: (id: string, database: string) => void;
    updateTabOpenTransaction: (id: string, openTransaction: boolean) => void;
    updateTabConnectionAndDatabase: (id: string, connectionId: string, database: string) => void;
    setTabPlanBaseline: (id: string, baseline: PlanBaseline | undefined) => void;
    setTabRunning: (id: string, running: boolean) => void;
    setTabResult: (id: string, result: QueryResult, originalQuerySql?: string) => void;
    setTabResults: (id: string, results: QueryResult[], activeResultIndex?: number) => void;
    setActiveResultIndex: (id: string, index: number) => void;
    initTabResult: (id: string, fields: FieldInfo[], sql: string) => void;
    appendTabResultRows: (id: string, newRows: Record<string, unknown>[], shouldSaveCache?: boolean) => void;
    setTabError: (id: string, error: string, failedStatement?: FailedStatement) => void;
    /** Takes the error off a tab and leaves its results. */
    clearTabError: (id: string) => void;
    setTabSortConfig: (id: string, config: EditorTab['sortConfig']) => void;
    setTabQueryMode: (id: string, mode: QueryMode) => void;
    setTabTargetIndex: (id: string, index: string | undefined) => void;
    setTabSelectionStats: (id: string, stats: SelectionStats | null) => void;
    setTabAggregateType: (id: string, type: 'Sum' | 'Avg' | 'Min' | 'Max' | 'Count' | 'Count Numbers' | 'Count Empty') => void;
    renameTab: (id: string, title: string) => void;
    setEditabilityContext: (id: string, ctx: EditabilityContext) => void;
    /** Upsert a pending cell edit. Removes it if newValue === originalValue. */
    setPendingEdit: (id: string, edit: CellEdit) => void;
    removePendingEdit: (id: string, rowKey: string, field: string) => void;
    /** Add or remove a pending delete */
    togglePendingDelete: (id: string, del: RowDelete) => void;
    clearPendingEdits: (id: string) => void;
    /** Add a new pending insert row */
    addPendingInsert: (id: string, insert: PendingInsert) => void;
    /** Update a cell value within a pending insert row */
    updatePendingInsertCell: (id: string, insertId: string, colName: string, value: unknown) => void;
    /** Remove a pending insert row */
    removePendingInsert: (id: string, insertId: string) => void;
    /** Clear all pending insert rows */
    clearPendingInserts: (id: string) => void;
    setAppliedSave: (id: string, applied: EditorTab['appliedSave']) => void;
    /** Update a bind parameter's details for the specified tab */
    updateTabParameterValues: (id: string, name: string, input: ParameterInput) => void;
    /** Replace all bind parameter values for the specified tab */
    setTabParameterValues: (id: string, values: Record<string, ParameterInput>) => void;
    /** Remove rows from the result by their original row indices (for optimistic delete) */
    removeResultRows: (id: string, rowIndices: number[]) => void;
    /**
     * Apply pending edits to result rows, remove deleted rows, insert new rows, and clear pending state.
     * `savedEdits` are the ones the save sent: an edit made since stays pending.
     */
    commitPendingChanges: (id: string, deletedRowIndices: number[], newRows?: {
        row: Record<string, unknown>;
        index: number;
    }[], savedEdits?: CellEdit[]) => void;
    updateSchemaTabState: (id: string, mode: 'create' | 'edit', definition: TableDefinition) => void;
    updateTableEditorDraft: (id: string, draft: TableEditorDraft | undefined) => void;
    updateTriggerTabState: (id: string, mode: 'create' | 'edit', definition: TriggerDefinition) => void;
    updateFunctionTabState: (id: string, definition: FunctionDefinition) => void;
    updateProcedureTabState: (id: string, definition: FunctionDefinition) => void;
    updateSequenceTabState: (id: string, definition: SequenceDefinition) => void;
    updateViewTabState: (id: string, definition: ViewDefinition) => void;
    updateEnumTabState: (id: string, definition: EnumTypeInfo) => void;
    updateCompositeTabState: (id: string, definition: CompositeTypeInfo) => void;
    updateEventTabState: (id: string, definition: EventDefinition) => void;
    updateTriggerEditorDraft: (id: string, draft: TriggerEditorDraft | undefined) => void;
    updateEventEditorDraft: (id: string, draft: EventEditorDraft | undefined) => void;
    updateTabEditorHeight: (id: string, height: number) => void;
    /** Records (or clears) the height to restore when the results pane is reopened. */
    setTabEditorHeightBeforeCollapse: (id: string, height: number | undefined) => void;
    /** Stashes one editor's Monaco view state (by key) so a remounted cold tab can restore it. */
    setTabEditorViewState: (id: string, key: string, viewState: unknown) => void;
    moveTab: (fromIndex: number, toIndex: number) => void;
    /**
     * Close every tab in the same sidebar section as `sectionOfTabId` — or, with
     * no argument, every tab in the workspace, which is what the flat horizontal
     * strip means by "all".
     */
    closeAllTabs: (sectionOfTabId?: string) => Promise<void> | void;
    /** Close exactly these tabs — one host's terminals, say — asking once if any hold live sessions. */
    closeTabs: (ids: readonly string[]) => Promise<void> | void;
    closeOtherTabs: (id: string, withinSection?: boolean) => Promise<void> | void;
    /** Closes every tab positioned after `id`, leaving `id` and those before it. */
    closeTabsToRight: (id: string, withinSection?: boolean) => Promise<void> | void;
}

export type { EditorTab as E, FailedStatement as F, SelectionStats as S, TableEditorDraft as T, EventEditorDraft as a, TabsStore as b, TriggerEditorDraft as c };
