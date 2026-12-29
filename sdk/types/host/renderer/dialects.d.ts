import { JSX, ComponentType } from 'react';
import { FieldInfo } from '@shared/types/query.types';
import { MenuItem } from './ui.js';
import { S as SectionDef } from '../../chunks/types-DTAUEYpX.js';
import { DbDraft } from './connectionDialog.js';
import { CompletionDialectStrategy } from './sqlCompletion.js';
import { DialectKeywordCatalog } from './sqlKeywords.js';
import { T as TableMenuStrategy, R as RoutineCall, b as RoutineTemplates } from '../../chunks/dialectMenuTypes-CfdKmlCh.js';
import { DatabaseMenuContext } from './explorerMenus.js';
export { g as getConnectionCapabilities } from '../../chunks/registry-ok3KIaw2.js';
import { DialectId } from '@shared/types/connection.types';
import { SqlSyntaxCapabilities } from '@host/shared/dialects/sqlSyntax';
export { D as DialectQueryModeContribution, Q as QueryModeCompletionContext, a as QueryModeDestructiveConfirmText, b as QueryModeEditorProps, c as QueryModeExplainRequest, e as QueryModeTranslationViewProps } from '../../chunks/queryModes-BTCnlT3U.js';
import 'lucide-react';
import '@host/shared/kinds/core';
import '@shared/types/connectionTest.types';
import '../../chunks/schema.queries-CG57mtBQ.js';
import '@host/shared/dialects/queryExecution';
import 'zustand';
import '../../chunks/tabs.types-CqFPpc5S.js';
import '@shared/types/document.types';
import '@shared/types/planDiff.types';
import '@host/renderer/tabKinds';
import '../../chunks/core-BwIVrcuv.js';
import '@shared/types/ipc.types';
import '../../chunks/dialog.store-DGLxmLPr.js';
import '@host/shared/dialects/connection';
import 'monaco-editor';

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

/** Whether its connections can be asked in SQL, whatever else they take. */
declare function isQueriedInSql(dialect: DialectId): boolean;
/** Whether a query tab or widget lets the person pick how its text is interpreted (e.g. a search engine). */
declare function offersQueryModeChoice(dialect: DialectId): boolean;

declare function getSqlSyntaxCapabilities(dialect: DialectId): SqlSyntaxCapabilities;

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
    /** Per-sequence details SQL when the engine reads from the sequence itself (so the name cannot be bound as a parameter). */
    detailsFor?(schema: string, name: string): string;
    /** Drop SQL when the engine does not accept `DROP SEQUENCE "schema"."name" [CASCADE]`. */
    drop?(schema: string, name: string): string;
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
    /**
     * The JSON of a cell whose text stands for a structured or typed value, for the JSON view and the JSON exports. Over
     * several lines when `indent` is given, which is what the cell's line starts with. Undefined for a cell the app writes
     * as it is.
     */
    readonly cellJson?: (value: unknown, field: FieldInfo, indent?: string) => string | undefined;
}

export { GENERIC_INSERT_SCRIPT, getSqlSyntaxCapabilities, isQueriedInSql, offersQueryModeChoice };
export type { DialectConnectionMeta, DialectConnectionUi, DialectEditorUi, DialectIcon, DialectIconProps, DialectPlanView, DialectResultsUi, DialectUi, ExtensionPlanViewKinds, InsertScriptStrategy, OpenTableTarget, QualifiedSequenceFields, SequenceFields, SequenceStatements, UserEnumContext };
