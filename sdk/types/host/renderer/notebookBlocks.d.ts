import * as React from 'react';
import { ReactNode, LazyExoticComponent, ComponentType } from 'react';
import * as _host_shared_registry from '@host/shared/registry';
import { Disposable } from '@host/shared/registry';

type NotebookBlockConfig = Readonly<Record<string, unknown>>;
interface NotebookBlockProps {
    config: NotebookBlockConfig;
    /** Saves it in the document. */
    onConfigChange: (config: NotebookBlockConfig) => void;
    isEditable: boolean;
}
/** A new block has the config `{}`. Nothing runs a block but the user, in the block itself. */
interface NotebookBlockDef {
    /** Within its extension. Saved documents name it, so it never changes. */
    readonly id: string;
    readonly title: string;
    readonly description: string;
    readonly keywords: readonly string[];
    readonly icon: () => ReactNode;
    readonly component: LazyExoticComponent<ComponentType<NotebookBlockProps>>;
}
declare const notebookBlockRegistry: _host_shared_registry.Registry<NotebookBlockDef>;
declare const registerNotebookBlock: (extensionId: string, def: NotebookBlockDef) => Disposable;
/** The blocks that can be added now, by their full id. */
declare const listNotebookBlocks: () => readonly NotebookBlockDef[];
interface NotebookBlockViewProps extends NotebookBlockProps {
    /** The full id. */
    kind: string;
}
/** Draws a block, or says which extension it needs. It follows an extension that comes or goes. */
declare function NotebookBlockView({ kind, ...props }: NotebookBlockViewProps): React.JSX.Element;

export { NotebookBlockView, listNotebookBlocks, notebookBlockRegistry, registerNotebookBlock };
export type { NotebookBlockConfig, NotebookBlockDef, NotebookBlockProps, NotebookBlockViewProps };
