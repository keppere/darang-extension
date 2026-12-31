import { ComponentType, MutableRefObject } from 'react';
import * as monaco from 'monaco-editor';
import { ConnectionConfig, DialectId } from '@shared/types/connection.types';
import { QueryMode } from '@host/shared/dialects/queryExecution';
import { T as TableSchema } from './schema.queries-CG57mtBQ.js';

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
    getBlockAtLine(fullText: string, lineNumber: number, 
    /** 1-based, for languages that allow several statements on a line. */
    column?: number): {
        text: string;
        startLine?: number;
        endLine?: number;
    };
}
/** A mistake in the text of an editor. Offsets are UTF-16, `end` exclusive. */
interface QueryModeProblem {
    readonly message: string;
    readonly start: number;
    readonly end: number;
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
    /** It only reads, or can be taken back, so the question does not say that it cannot be undone. */
    readonly changesNothing?: boolean;
}
/** The selected text, or the statement at the cursor, to explain. */
interface QueryModeExplainRequest {
    readonly text: string;
    readonly connectionId: string;
    readonly database?: string;
}
/** "Explain" of a query mode whose plans open in a view of the pack; the host's own plan viewer is for SQL. */
interface QueryModeExplain {
    readonly label: string;
    readonly title: string;
    /** Rejects with an `Error` that says why when the text cannot be explained. */
    readonly show: (request: QueryModeExplainRequest) => Promise<void>;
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
    onRunAll?: () => void;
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
    /** The editor closes brackets and quotes as they are typed. */
    readonly closesBrackets?: boolean;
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
    /** The first mistake in the text, which the editor underlines. */
    readonly findProblem?: (text: string) => QueryModeProblem | undefined;
    readonly assessRisk?: (query: string, config?: ConnectionConfig) => QueryModeRiskAssessment;
    /**
     * Why the connection will not run this statement, whatever the user says. Asked for every statement of a run before
     * the first one is sent; the worker still judges each for itself.
     */
    readonly runRefusal?: (query: string, config?: ConnectionConfig) => string | undefined;
    readonly destructiveConfirm?: (query: string, config?: ConnectionConfig, 
    /** The one the statement runs in, when the caller knows it. */
    database?: string) => QueryModeDestructiveConfirmText | null;
    readonly modifySort?: (query: string, column: string, direction: 'ASC' | 'DESC') => string;
    /** Whether running this may have made or removed objects the tree lists. `rows` are those it returned. */
    readonly changesSchema?: (query: string, rows: readonly Record<string, unknown>[] | undefined) => boolean;
    readonly nonReadSortError?: string;
    /** The request for the rows after the `loaded` ones, or undefined when there are none or the server has no way to ask. */
    readonly nextPage?: (query: string, loaded: number) => string | undefined;
    readonly browseQuery?: (limit: number) => string;
    readonly runLabels: QueryModeRunLabels;
    readonly explain?: QueryModeExplain;
    readonly Editor?: ComponentType<QueryModeEditorProps>;
    readonly TranslationView?: ComponentType<QueryModeTranslationViewProps>;
}
declare module '@host/renderer/dialectPacks' {
    interface DialectRendererPack {
        readonly queryModes?: Partial<Record<QueryMode, DialectQueryModeContribution>>;
    }
}

export type { DialectQueryModeContribution as D, QueryModeCompletionContext as Q, QueryModeDestructiveConfirmText as a, QueryModeEditorProps as b, QueryModeExplainRequest as c, QueryModeProblem as d, QueryModeTranslationViewProps as e };
