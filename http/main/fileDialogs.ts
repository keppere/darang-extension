import {
  BrowserWindow,
  dialog,
  type OpenDialogOptions,
  type SaveDialogOptions,
  type WebContents
} from 'electron';
import { safeFileName } from '../shared/fileName';

/** Asks for one file. `undefined` when none was picked. */
export async function askForFile(
  sender: WebContents,
  filters?: OpenDialogOptions['filters']
): Promise<string | undefined> {
  const window = BrowserWindow.fromWebContents(sender);
  const options: OpenDialogOptions = { properties: ['openFile'], filters };
  const { filePaths } = await (window
    ? dialog.showOpenDialog(window, options)
    : dialog.showOpenDialog(options));
  return filePaths[0];
}

/** Asks where to save a file. `undefined` when the user thought better of it. */
export async function askWhereToSave(
  sender: WebContents,
  suggestedName: string,
  options: SaveDialogOptions = {}
): Promise<string | undefined> {
  // A path in the name would choose the folder for the user.
  const defaultPath = safeFileName(suggestedName, 'reply');
  const window = BrowserWindow.fromWebContents(sender);
  const { canceled, filePath } = await (window
    ? dialog.showSaveDialog(window, { ...options, defaultPath })
    : dialog.showSaveDialog({ ...options, defaultPath }));
  return canceled || !filePath ? undefined : filePath;
}
