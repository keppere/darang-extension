import * as React from 'react';
import { LazyExoticComponent, ComponentType } from 'react';
import * as _host_shared_registry from '@host/shared/registry';
import { Disposable } from '@host/shared/registry';
import { DashboardWidgetSource, DashboardWidgetOutput } from '@shared/types/query.types';
export { DashboardWidgetSource } from '@shared/types/query.types';

/** Plain JSON in a document that syncs and can be given to someone else: ids and choices only. */
type WidgetSourceConfig = DashboardWidgetSource['config'];
/** `truncated`: there were more rows than asked for, `totalRows` in all. */
type WidgetSourceRows = Required<Pick<DashboardWidgetOutput, 'rows' | 'fields' | 'executionTimeMs' | 'truncated' | 'totalRows'>>;
interface WidgetSourceEditorProps {
    config: WidgetSourceConfig;
    onConfigChange: (config: WidgetSourceConfig) => void;
}
/** A new widget has the config `{}`. */
interface WidgetSourceDef {
    /** Within its extension. Saved documents name it, so it never changes. */
    readonly id: string;
    /** In the widget's settings, beside "Database query". */
    readonly label: string;
    readonly editor: LazyExoticComponent<ComponentType<WidgetSourceEditorProps>>;
    /**
     * Reads the rows. It is called without the user, on a timer, so it changes nothing and asks nothing: whatever would
     * need the user is an error, and its message is shown in the widget.
     */
    readonly read: (config: WidgetSourceConfig, options: {
        signal: AbortSignal;
        maxRows: number;
    }) => Promise<WidgetSourceRows>;
}
declare const widgetSourceRegistry: _host_shared_registry.Registry<WidgetSourceDef>;
declare const registerWidgetSource: (extensionId: string, def: WidgetSourceDef) => Disposable;
/** By its full id, `<extension>.<id>`. */
declare const getWidgetSource: (kind: string) => WidgetSourceDef | undefined;
/** The sources a widget can have now. The same array until one comes or goes. */
declare const useWidgetSources: () => readonly WidgetSourceDef[];
interface WidgetSourceEditorViewProps extends WidgetSourceEditorProps {
    /** The full id. */
    kind: string;
}
/** The settings of a widget's source, or which extension it needs. */
declare function WidgetSourceEditor({ kind, ...props }: WidgetSourceEditorViewProps): React.JSX.Element;
/** Stands in for a widget whose source no running extension provides. */
declare const MissingWidgetSource: ({ kind }: {
    kind: string;
}) => React.JSX.Element;

export { MissingWidgetSource, WidgetSourceEditor, getWidgetSource, registerWidgetSource, useWidgetSources, widgetSourceRegistry };
export type { WidgetSourceConfig, WidgetSourceDef, WidgetSourceEditorProps, WidgetSourceEditorViewProps, WidgetSourceRows };
