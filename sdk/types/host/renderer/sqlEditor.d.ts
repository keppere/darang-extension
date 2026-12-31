import * as React$1 from 'react';
import * as monaco from 'monaco-editor';
import { F as FailedStatement } from '../../chunks/tabs.types-BBxpv7Pc.js';
import '../../chunks/core-CsXc-2lV.js';
import { d as QueryModeProblem } from '../../chunks/queryModes-Dl9bRRss.js';
import { DialectId } from '@shared/types/connection.types';
import { ParameterInput } from '@shared/types/query.types';
import { QueryMode } from '@host/shared/dialects/queryExecution';
import '@shared/types/document.types';
import '@shared/types/planDiff.types';
import '@host/renderer/tabKinds';
import '../../chunks/schema.queries-CG57mtBQ.js';

/** The editor's query mode. */
type ParameterMode = QueryMode;

interface ParameterChipsConfig {
    dialect: DialectId;
    mode: ParameterMode;
    /** The tab's bound values; a placeholder with none shows as unfilled. */
    values: Record<string, ParameterInput> | undefined;
    /** A click on a placeholder in the text: open the popup on its field. */
    onParameterClick: (key: string) => void;
}

declare global {
    interface Window {
        /** The focused editor, for the e2e specs. */
        e2eSqlEditor?: monaco.editor.IStandaloneCodeEditor;
        /** The focused request-console editor (a dialect's query mode), for the e2e and UAT drivers. */
        e2eDslEditor?: monaco.editor.IStandaloneCodeEditor;
    }
}
interface SqlEditorProps {
    value: string;
    onChange: (value: string) => void;
    /** The connection whose schema completes; absent for an editor bound to none (no providers are registered). */
    connectionId?: string;
    database?: string;
    theme: string;
    onRun?: () => void;
    /** Ctrl/Cmd+Shift+Enter. Falls back to onRun when not supplied. */
    onRunAll?: () => void;
    /** Ctrl/Cmd+Alt+Enter: run the whole batch (SQL Server). Falls back to onRun when not supplied. */
    onRunBatch?: () => void;
    /** Ctrl/Cmd+Shift+E. */
    onExplain?: () => void;
    editorRef?: React.MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;
    readOnly?: boolean;
    language?: string;
    autoClosingBrackets?: monaco.editor.EditorAutoClosingStrategy;
    autoClosingQuotes?: monaco.editor.EditorAutoClosingStrategy;
    quickSuggestions?: monaco.editor.IQuickSuggestionsOptions;
    closeSuggestOnSpace?: boolean;
    /** The window handle the focused editor is published under for the e2e specs. */
    e2eHandle?: 'e2eSqlEditor' | 'e2eDslEditor';
    /**
     * Monaco view state (cursor, selection, scroll, folds) to replay on mount.
     * Set by the host so a tab that was unmounted while cold and is now being
     * reopened lands the caret where the user left it. Paired with
     * `onSaveViewState`, which the host calls to stash the latest state.
     */
    initialViewState?: unknown;
    onSaveViewState?: (viewState: unknown) => void;
    /** Highlight bind-parameter placeholders as chips (the query editor tab; off elsewhere). */
    parameterChips?: ParameterChipsConfig;
    /** Finds the first mistake in the text, which is underlined. Must keep its identity between renders. */
    findProblem?: (text: string) => QueryModeProblem | undefined;
    /** The statement the last run failed at, which is underlined until the text changes. */
    failedStatement?: FailedStatement;
    /** Takes the focus as it opens, unless something else has it. */
    focusesWhenIdle?: boolean;
    /** Placeholder text shown when the editor is empty */
    placeholder?: string;
}
declare function SqlEditor({ value, onChange, connectionId, database, theme, language, placeholder, autoClosingBrackets, autoClosingQuotes, quickSuggestions, closeSuggestOnSpace, e2eHandle, onRun, onRunAll, onRunBatch, onExplain, readOnly, editorRef: parentEditorRef, initialViewState, onSaveViewState, parameterChips, findProblem, failedStatement, focusesWhenIdle }: SqlEditorProps): React$1.JSX.Element;

export { SqlEditor };
