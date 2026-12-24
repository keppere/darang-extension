import { ComponentType, MutableRefObject, JSX } from 'react';
import { MenuItem } from './ui.js';
import { S as SectionDef } from '../../chunks/types-CQln_gRI.js';
import { DbDraft } from './connectionDialog.js';
import { TableSchema, CompletionDialectStrategy } from './sqlCompletion.js';
import { DialectKeywordCatalog } from './sqlKeywords.js';
import { T as TableMenuStrategy, R as RoutineCall, b as RoutineTemplates } from '../../chunks/dialectMenuTypes-CqCKlgKh.js';
import { DatabaseMenuContext } from './explorerMenus.js';
import { FieldInfo } from '@shared/types/query.types';
export { g as getConnectionCapabilities } from '../../chunks/registry-ok3KIaw2.js';
import { DialectId, ConnectionConfig } from '@shared/types/connection.types';
import { SqlSyntaxCapabilities } from '@host/shared/dialects/sqlSyntax';
import * as monaco from 'monaco-editor';
import { QueryMode } from '@host/shared/dialects/queryExecution';
import 'lucide-react';
import '@host/shared/kinds/core';
import '@shared/types/connectionTest.types';
import 'zustand';
import '../../chunks/tabs.types-DR1UpUmg.js';
import '@shared/types/document.types';
import '@shared/types/planDiff.types';
import '@host/renderer/tabKinds';
import '../../chunks/core-I6fLUjnD.js';
import '@shared/types/ipc.types';
import '../../chunks/dialog.store-DGLxmLPr.js';
import '@host/shared/dialects/connection';

/** Core plan view kinds rendered by built-in host components. */
type CorePlanViewKind = 'showplan-xml' | 'json-tree';
/**
 * Extension plan view kinds, registered by dialect packs via
 * `declare module '@host/renderer/dialects'`.
 */
interface ExtensionPlanViewKinds {
}
/** How a dialect's execution plan is drawn once it is in the result. */
type PlanViewKind = CorePlanViewKind | keyof ExtensionPlanViewKinds;
/** The plans a query editor can ask for besides the plain run. */
type PlanAction = 'estimated' | 'actual';
interface PlanUi {
    viewKind: PlanViewKind;
    /** Extra plan buttons the toolbar offers (SQL Server asks for estimated and actual plans). */
    actions: readonly PlanAction[];
}

/**
 * What an INSERT script needs beyond the generic rules: columns the server fills (and refuses a value
 * for), a literal form of its own, and columns whose values the grid holds inexactly.
 */
interface InsertScriptStrategy {
    omitsField(field: FieldInfo): boolean;
    /** The literal for a non-null, non-binary value, or null when the generic rules apply. */
    literal(val: unknown, typeStr: string | undefined, text: () => string): string | null;
    /** Fields whose values may be rounded: the script says so rather than let it look exact. */
    lossyFields(fields: FieldInfo[]): FieldInfo[];
}
declare const GENERIC_INSERT_SCRIPT: InsertScriptStrategy;

/** Whether a query tab or widget lets the person pick how its text is interpreted (e.g. a search engine). */
declare function offersQueryModeChoice(dialect: DialectId): boolean;

declare function getSqlSyntaxCapabilities(dialect: DialectId): SqlSyntaxCapabilities;

/** Labels and tooltips shown by the editor toolbar's Run button for a non-SQL query mode. */
interface QueryModeRunLabels {
    readonly mainTitlePrefix: string;
    readonly currentLabel: string;
    readonly currentTitlePrefix: string;
    readonly allLabel: string;
    readonly allTitlePrefix: string;
}
/** A single discrete request block parsed out of a multi-request console document. */
interface QueryModeConsoleBlock {
    readonly raw: string;
    readonly startLine: number;
    readonly endLine: number;
}
/** Console block parser for request-console query modes. */
interface QueryModeConsoleParser {
    parseBlocks(fullText: string): QueryModeConsoleBlock[];
    getBlockAtLine(fullText: string, lineNumber: number): {
        text: string;
        startLine?: number;
        endLine?: number;
    };
}
/** Risk verdict returned by a query mode's classifier (`assessRisk`). */
interface QueryModeRiskAssessment {
    readonly risk: 'read' | 'write' | 'destructive';
    readonly method?: string;
    readonly path?: string;
}
/** Copy shown in the destructive/production confirmation dialog for a non-SQL query mode. */
interface QueryModeDestructiveConfirmText {
    readonly title: string;
    readonly productionTitle: string;
    readonly scope: string;
    readonly body: string;
}
/** Props passed to a query mode's custom lazy editor component. */
interface QueryModeEditorProps {
    value: string;
    onChange: (value: string) => void;
    connectionId?: string;
    database?: string;
    theme: string;
    readOnly?: boolean;
    onRun?: () => void;
    editorRef?: MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;
    initialViewState?: unknown;
    onSaveViewState?: (viewState: unknown) => void;
}
/** Props passed to a query mode's lazy EXPLAIN translation view component. */
interface QueryModeTranslationViewProps {
    jsonString: string;
    dialect: DialectId;
    connectionId?: string;
    database?: string;
    onOpenInTab?: (text: string, title: string, mode?: QueryMode) => void;
}
/** Host context handed to a query mode when registering Monaco completion and hover providers. */
interface QueryModeCompletionContext {
    readonly monaco: typeof monaco;
    readonly getSchema: () => TableSchema[];
    readonly connectionId: string;
    readonly database: string;
    readonly loadColumns: (connectionId: string, database: string, table: string, schema?: string) => Promise<void>;
}
/**
 * Renderer contribution for a non-SQL query mode (Monaco language, completion, formatting,
 * block parsing, risk assessment, destructive confirmation copy, and optional lazy UI views).
 */
interface DialectQueryModeContribution {
    readonly label: string;
    readonly description: string;
    readonly supportsParameters: boolean;
    readonly supportsTargetIndex?: boolean;
    readonly monacoLanguage: string;
    readonly monarchTokenizer: monaco.languages.IMonarchLanguage;
    readonly registerCompletion: (ctx: QueryModeCompletionContext) => {
        completionProvider: monaco.languages.CompletionItemProvider;
        hoverProvider: monaco.languages.HoverProvider;
    };
    readonly formatQuery?: (text: string) => string;
    readonly formatLabel?: string;
    readonly formatTooltip: string;
    readonly formatUnsupportedReason?: string;
    readonly console?: QueryModeConsoleParser;
    readonly assessRisk?: (query: string, config?: ConnectionConfig) => QueryModeRiskAssessment;
    readonly destructiveConfirm?: (query: string, config?: ConnectionConfig) => QueryModeDestructiveConfirmText | null;
    readonly modifySort?: (query: string, column: string, direction: 'ASC' | 'DESC') => string;
    readonly nonReadSortError?: string;
    readonly browseQuery?: (limit: number) => string;
    readonly runLabels: QueryModeRunLabels;
    readonly Editor?: ComponentType<QueryModeEditorProps>;
    readonly TranslationView?: ComponentType<QueryModeTranslationViewProps>;
}
declare module '@host/renderer/dialectPacks' {
    interface DialectRendererPack {
        readonly queryModes?: Partial<Record<QueryMode, DialectQueryModeContribution>>;
    }
}

interface DialectIconProps {
    className?: string;
    width?: string | number;
    height?: string | number;
}
type DialectIcon = (props: DialectIconProps) => JSX.Element;
interface DialectConnectionMeta {
    readonly label: string;
    readonly blurb: string;
    readonly primaryLabel: string;
}
interface UserEnumContext {
    connectionId: string;
    database: string;
    schema: string | undefined;
}
/** The pack's kind in the connection dialog: picker card, sections and suggested name. */
interface DialectConnectionUi {
    readonly meta: DialectConnectionMeta;
    readonly sections: SectionDef<DbDraft>[];
    readonly suggestName?: (draft: DbDraft) => string | undefined;
}
/** A table or view to open, from any surface that lists them. */
interface OpenTableTarget {
    connectionId: string;
    database: string;
    table: string;
    schema?: string;
}
/** Explorer and schema-editor contributions of a dialect pack. Eager, like the core tables they join. */
interface DialectUi {
    readonly tableMenu: TableMenuStrategy;
    readonly databaseMenu: (context: DatabaseMenuContext) => MenuItem[];
    /** Opens a table or view in the pack's own tab (or focuses the one already on it) and resolves to the tab's id. Omitted: a
     *  browse tab with its first rows, read with a `SELECT`. */
    readonly openTable?: (target: OpenTableTarget) => Promise<string>;
    readonly routineCall: RoutineCall;
    readonly routineTemplates: RoutineTemplates | null;
    readonly readUserEnums: (ctx: UserEnumContext) => Promise<Map<string, string> | undefined>;
    /** SQL that returns a row when the server has named time zones loaded (the event editor warns when it returns none);
     *  null when the dialect has no such catalog. */
    readonly namedTimeZonesProbe: string | null;
    /** Custom function editor component when `SchemaCapabilities.functionEditor` names an extension editor, or null. */
    readonly functionEditor: ComponentType<{
        tabId: string;
    }> | null;
    /** The sequence editor's statements for an engine whose sequences have no owning column and no `nextval`, or null for
     *  the standard `CREATE SEQUENCE … OWNED BY` editor. */
    readonly sequenceStatements: SequenceStatements | null;
}
/** The sequence settings the editor edits, as typed. */
interface SequenceFields {
    incrementBy: string;
    minVal: string;
    maxVal: string;
    cacheSize: string;
    cycle: boolean;
}
interface QualifiedSequenceFields extends SequenceFields {
    schema: string;
    name: string;
}
/** A pack's own sequence SQL (`DialectUi.sequenceStatements`). */
interface SequenceStatements {
    /** Catalog read for one sequence, bound as (schema, name). Returns data_type, start_value, min_value, max_value,
     *  increment_by, cycle, cache_size and last_value, numbers as text so a bigint stays exact. */
    readonly detailsSql: string;
    create(schema: string, name: string, fields: SequenceFields): string;
    /** The statements that turn the loaded sequence into the edited one, in the order they must run. */
    alter(old: QualifiedSequenceFields, next: QualifiedSequenceFields): string[];
    advance(schema: string, name: string): string;
    restart(schema: string, name: string): string;
    /** The next value handed out will be `value`; throws for anything but a whole number. */
    setNext(schema: string, name: string, value: string): string;
}
/** Editor-chunk UI contributions of a dialect pack (imported only by Monaco editor registries). */
interface DialectEditorUi {
    readonly keywords: DialectKeywordCatalog;
    readonly completion: CompletionDialectStrategy;
}
interface DialectPlanView {
    matches(fields: Array<{
        name: string;
    }>): boolean;
    Component: ComponentType<{
        rows: Array<Record<string, unknown>>;
    }>;
}
/** Results-chunk UI contributions of a dialect pack (imported only by results/explain/export code). */
interface DialectResultsUi {
    readonly planUi: PlanUi;
    readonly planView?: DialectPlanView;
    readonly insertScript: InsertScriptStrategy;
}

export { GENERIC_INSERT_SCRIPT, getSqlSyntaxCapabilities, offersQueryModeChoice };
export type { DialectConnectionMeta, DialectConnectionUi, DialectEditorUi, DialectIcon, DialectIconProps, DialectPlanView, DialectQueryModeContribution, DialectResultsUi, DialectUi, ExtensionPlanViewKinds, InsertScriptStrategy, OpenTableTarget, QualifiedSequenceFields, QueryModeCompletionContext, QueryModeDestructiveConfirmText, QueryModeEditorProps, QueryModeTranslationViewProps, SequenceFields, SequenceStatements, UserEnumContext };
