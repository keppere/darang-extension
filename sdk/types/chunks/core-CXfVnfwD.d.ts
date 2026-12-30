import { TableDefinition, ViewDefinition, TriggerDefinition, EventDefinition, FunctionDefinition, SequenceDefinition, EnumTypeInfo, CompositeTypeInfo } from '@shared/types/query.types';
import { T as TableEditorDraft, c as TriggerEditorDraft, a as EventEditorDraft } from './tabs.types-DQwZcXlQ.js';

/** The table a `table` tab shows; one opened from SQL alone (a pragma, the ERD) names neither. */
interface TableTabPayload {
    table?: string;
    schema?: string;
}
declare module '@host/renderer/tabKinds' {
    interface TabPayloads {
        /** The SQL editor over its results. */
        query: Record<string, never>;
        /** A table's rows. Not `table-editor`. */
        table: TableTabPayload;
    }
}

interface EditorState<Definition> {
    mode: 'create' | 'edit';
    database: string;
    schema?: string;
    initialDefinition?: Definition;
}
/** A new routine is a SQL scaffold in the same editor; `mode` goes once it is saved. */
type RoutineState = Omit<EditorState<FunctionDefinition>, 'mode'> & {
    mode?: 'create';
};
declare module '@host/renderer/tabKinds' {
    interface TabPayloads {
        'table-editor': EditorState<TableDefinition> & {
            draft?: TableEditorDraft;
        };
        'view-editor': EditorState<ViewDefinition> & {
            /** This tab edits a materialized view rather than a regular view. */
            isMaterialized?: boolean;
        };
        'trigger-editor': EditorState<TriggerDefinition> & {
            draft?: TriggerEditorDraft;
        };
        'event-editor': Omit<EditorState<EventDefinition>, 'schema'> & {
            draft?: EventEditorDraft;
        };
        'function-editor': RoutineState;
        'procedure-editor': RoutineState;
        'sequence-editor': EditorState<SequenceDefinition>;
        'enum-editor': EditorState<EnumTypeInfo>;
        'composite-editor': EditorState<CompositeTypeInfo>;
        /** Read-only: a DOMAIN is altered via raw SQL. */
        'domain-viewer': {
            database: string;
            schema?: string;
            name: string;
        };
    }
}

/** A tool tab shows its connection and database, which the tab itself carries. */
type NoPayload = Record<string, never>;
declare module '@host/renderer/tabKinds' {
    interface TabPayloads {
        'database-insights': NoPayload;
        'roles-manager': NoPayload;
        'extensions-manager': NoPayload;
        erd: NoPayload;
        'logs-queries': NoPayload;
        'event-monitor': NoPayload;
        'query-history': NoPayload;
        'dev-playground': NoPayload;
        /** The sticky Schema tab: one per open database, first in its section. Not `table-editor`. */
        'schema-browser': NoPayload;
        /** The saved backups and the form for a new one. */
        backup: NoPayload;
        /** Darang's own extensions: installed, updates, the catalog. */
        'extensions-app': NoPayload;
    }
}
