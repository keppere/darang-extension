import { K as KindId } from '../../chunks/types-DTAUEYpX.js';
export { hostDialogs } from '@host/renderer/dialogs';
import 'react';
import 'lucide-react';
import '@shared/types/connection.types';
import '@host/shared/kinds/core';
import '@shared/types/connectionTest.types';

/** Active UI theme id resolved by the host (e.g. `'dark-dimmed'` or `'light'`). */
declare function useThemeMode(): string;
/** Resolved base theme polarity (`'dark'` or `'light'`) for canvas renderers. */
declare function useThemeBase(): 'dark' | 'light';
/** True while a host modal dialog or connection dialog is blocking the workspace. */
declare function useIsModalOpen(): boolean;
/** Ensure a document-kind workspace section is added to the sidebar. */
declare function addHostWorkspaceTool(tool: string): void;
declare function confirmHostDialog(options: {
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    isDangerous?: boolean;
    checkbox?: {
        label: string;
        onConfirm: (checked: boolean) => void;
    };
}): Promise<boolean>;
declare function alertHostDialog(options: {
    title: string;
    message: string;
}): Promise<void>;
declare function promptHostDialog(options: {
    title: string;
    message: string;
    promptPlaceholder?: string;
    promptDefaultValue?: string;
    confirmText?: string;
    cancelText?: string;
}): Promise<string | null>;
/** Copy plain text to the system clipboard via IPC. */
declare function writeHostClipboardText(text: string): Promise<{
    success: boolean;
    error?: string;
}>;
/** Open the connection dialog on a saved connection (or remote host, or cluster) to edit it. */
declare function editSavedConnection(id: string): void;
/**
 * Open the connection dialog on a new connection of `kind`, optionally pre-filled (`draft`). `onSaved` hears its id once
 * it is saved, and nothing when the user gives up or saves one of another kind.
 */
declare function newConnectionOfKind(kind?: KindId, draft?: Record<string, unknown>, onSaved?: (id: string) => void): void;
/** Open the Settings window on `page`. */
declare function openHostSettings(page: string): void;
/** Open a kind's window (`KindRendererPack.appWindows`) over the app, closing Settings so it is what the user sees. */
declare function showAppWindow(id: string): void;

export { addHostWorkspaceTool, alertHostDialog, confirmHostDialog, editSavedConnection, newConnectionOfKind, openHostSettings, promptHostDialog, showAppWindow, useIsModalOpen, useThemeBase, useThemeMode, writeHostClipboardText };
