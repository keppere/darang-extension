import { ComponentType } from 'react';

/**
 * A window a connection kind opens over the app (known hosts), in its `KindRendererPack.appWindows`. `Component` is
 * `lazy`, so the pack loads without the window's code.
 */
interface AppWindowDef {
    /** How the assistant's view of the screen names it. */
    title: string;
    Component: ComponentType<{
        onClose: () => void;
    }>;
}

export type { AppWindowDef };
