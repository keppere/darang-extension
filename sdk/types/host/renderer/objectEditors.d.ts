import * as React from 'react';
import { ReactNode, ComponentProps } from 'react';
import { FunctionDefinition } from '@shared/types/query.types';

/**
 * The one place that decides what a database object looks like: its icon and
 * its colour. The tree, the tab strip, the context menus and the export dialog
 * all read from here, so a function is the same ƒ square wherever it appears.
 *
 * The keys are the navigator's icon keys (`ENTITY_ICON` in `navigator/tree.ts`).
 * To restyle an object kind, change it here and nowhere else.
 */
type ObjectKind = 'database' | 'schema' | 'table' | 'view' | 'materializedView' | 'function' | 'procedure' | 'trigger' | 'event' | 'sequence' | 'enum' | 'composite' | 'domain';
/**
 * What state an open object is in. Shown as a small badge on its icon:
 * `edit` and `new` mark an editor, `readonly` an object that can only be read.
 * A plain icon is an object being looked at.
 */
type ObjectMode = 'edit' | 'new' | 'readonly';
/** An editor's heading: the object's icon (badged with its mode) before its name. */
declare function ObjectTitle({ kind, mode, children }: {
    kind: ObjectKind;
    mode?: ObjectMode;
    children: ReactNode;
}): React.JSX.Element;

interface TabWorkspaceProps {
    /**
     * Left side of the header bar — a title, a breadcrumb, an inline name field, a
     * connection badge, whatever identifies this workspace. Kept short so the bar
     * stays one line.
     */
    title?: ReactNode;
    /**
     * Right side of the header bar — the primary actions for this tab (Save,
     * Discard, Run, Refresh…). This is where every tab's action buttons live.
     */
    actions?: ReactNode;
    /** The workspace content. Sits on `--color-bg-surface`, one step in from the header. */
    children: ReactNode;
    /** Extra classes for the body wrapper (it is already `flex min-h-0 flex-1 flex-col`). */
    bodyClassName?: string;
    /** Skip the body's default `overflow-hidden` (e.g. when the body scrolls itself). */
    scrollBody?: boolean;
}
/**
 * The standard shell every tab renders inside.
 *
 *  ┌───────────────────────────────────────────────┐
 *  │ title …                          actions       │  h-10, --color-bg-base (= the selected tab)
 *  ├───────────────────────────────────────────────┤
 *  │                                               │
 *  │  children                                     │  --color-bg-surface
 *  │                                               │
 *  └───────────────────────────────────────────────┘
 *
 * The header is a fixed 40px (`h-10`) action bar painted the same colour as the
 * active tab, so the tab flows straight into it. The body is one surface step
 * darker so content reads as a distinct pane.
 */
declare function TabWorkspace({ title, actions, children, bodyClassName, scrollBody }: TabWorkspaceProps): React.JSX.Element;

interface Props {
    sql: string;
    /** What the text is. Generated DDL is `sql`; a cluster object is `yaml`. */
    language?: string;
}
/**
 * Read-only Monaco view for generated SQL (DDL previews, dump output…). Same
 * highlighting as the editors, plus a copy-to-clipboard affordance.
 */
declare function SQLCodeView$1({ sql, language }: Props): React.JSX.Element;

/**
 * Return a copy of `ddl` the same length, with the interiors of `-- line` and
 * `/* block *\/` comments, `'…'` / `"…"` quoted spans and `$tag$…$tag$`
 * dollar-quoted bodies replaced by spaces (newlines kept). Delimiters
 * themselves are preserved so offsets and structural characters still line up.
 */
declare function maskNonCode(ddl: string): string;

declare function useEditorSave(tabId: string, onSave: () => void | Promise<void>): void;

/**
 * Wires a Monaco editor's view state (caret, selection, scroll, folds) to the
 * tabs store so it survives the editor being torn down — a tab evicted from the
 * mounted-tab window (see `useHotTabs`), or Monaco being recreated on a theme
 * switch. `key` separates the editors within one tab: `'main'` for a query tab,
 * `'body'` for a schema-object editor.
 *
 * The initial value is read once, imperatively — no store subscription, so a
 * later save can't re-trigger a restore on an editor that is still open.
 */
declare function useMonacoViewState(tabId: string, key: string): {
    initialViewState: unknown;
    onSaveViewState: (viewState: unknown) => void;
};

/** What a dialect pack's function editor reads from its open tab. */
interface RoutineEditorTabState {
    readonly connectionId: string;
    readonly database: string;
    readonly schema?: string;
    readonly initialDefinition?: FunctionDefinition;
}
/** Input for saving a dialect pack's routine editor back to the server and tab state. */
interface SaveRoutineInput {
    readonly tabId: string;
    readonly connectionId: string;
    readonly database: string;
    readonly schema?: string;
    readonly ddl: string;
    readonly saved: FunctionDefinition;
}
/** The function-editor tab `tabId`: its connection, database, schema and the definition it opened with. */
declare function useObjectEditorTab(tabId: string): RoutineEditorTabState | undefined;
/** Updates a tab's dirty indicator. */
declare function setTabDirty(tabId: string, dirty: boolean): void;
/** Saves a stored function via the schema adapter, updates tab state, and notifies the explorer tree. */
declare function saveRoutine(input: SaveRoutineInput): Promise<void>;
/** Read-only Monaco DDL preview, lazy-loaded so `monaco-editor` stays out of the eager module graph. */
declare function SQLCodeView(props: ComponentProps<typeof SQLCodeView$1>): React.FunctionComponentElement<React.SuspenseProps>;

export { ObjectTitle, SQLCodeView, TabWorkspace, maskNonCode, saveRoutine, setTabDirty, useEditorSave, useMonacoViewState, useObjectEditorTab };
export type { RoutineEditorTabState, SaveRoutineInput };
