interface SaveFileFilter {
    readonly name: string;
    readonly extensions: string[];
}
interface SaveFileDialogOptions {
    readonly defaultPath: string;
    readonly filters: SaveFileFilter[];
}
/** Prompt for a local file save path and return the chosen path, or undefined if cancelled. */
declare function showSaveFileDialog(options: SaveFileDialogOptions): Promise<string | undefined>;
/** Prompt for a local file path to open and return the chosen path, or undefined if cancelled. */
declare function showOpenFileDialog(filters?: SaveFileFilter[]): Promise<string | undefined>;
/** Prompt for a local file to open and return `{ filePath, content }` or `undefined` if cancelled. */
declare function openLocalFileWithDialog(filters: SaveFileFilter[]): Promise<{
    filePath: string;
    content: string;
} | undefined>;
/** Read a local file's UTF-8 text content through the host IPC bridge. */
declare function readLocalFile(filePath: string): Promise<string>;
/** Write text or binary content to a user-selected local file path. */
declare function writeLocalFile(filePath: string, content: string | Uint8Array): Promise<void>;
/** Open an http, https, or mailto link in the system browser. */
declare function openExternalUrl(url: string): Promise<void>;

export { openExternalUrl, openLocalFileWithDialog, readLocalFile, showOpenFileDialog, showSaveFileDialog, writeLocalFile };
export type { SaveFileDialogOptions, SaveFileFilter };
