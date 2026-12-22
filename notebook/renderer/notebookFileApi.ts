import { openLocalFileWithDialog, showSaveFileDialog, writeLocalFile } from '@host/renderer/files';

export const notebookFileApi = {
  /** Open a native dialog and read a `.dnb` notebook file. */
  open: async (): Promise<{ filePath: string; content: string } | undefined> =>
    openLocalFileWithDialog([{ name: 'Darang Notebook', extensions: ['dnb'] }]),

  /** Show a save-as dialog and write the notebook JSON. */
  saveAs: async (json: string, defaultTitle?: string): Promise<string | undefined> => {
    const filePath = await showSaveFileDialog({
      defaultPath: defaultTitle ? `${defaultTitle}.dnb` : 'notebook.dnb',
      filters: [{ name: 'Darang Notebook', extensions: ['dnb'] }]
    });
    if (!filePath) return undefined;
    await writeLocalFile(filePath, json);
    return filePath;
  },

  /** Write notebook JSON to an existing path (no dialog). */
  save: async (filePath: string, json: string): Promise<void> => {
    await writeLocalFile(filePath, json);
  }
};
