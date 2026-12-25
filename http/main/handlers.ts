import { app, BrowserWindow, dialog, type OpenDialogOptions } from 'electron';
import type { ExtensionIpc } from '@host/main/ipc';
import { log as rootLog } from '@host/main/log';
import { clamp } from '@shared/utils/math';
// The `http:` channels this file registers, merged into IpcChannels.
import type {} from '../shared/ipc';
import type { EngineClient } from './engineClient';
import {
  allowOrigin,
  listEnvironments,
  openChanged,
  openForSending,
  removeEnvironment,
  saveEnvironment,
  setEnvironmentProjects
} from './environmentStore';
import { FileGrants } from './fileGrants';
import { createRequestRunner } from './requestRunner';

const log = rootLog.child('http');

const MAX_PART_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

export function registerHttpHandlers({ handle }: ExtensionIpc, engine: EngineClient): void {
  handle('http:env-list', () => listEnvironments());
  handle('http:env-save', change => saveEnvironment(change));
  handle('http:env-set-projects', ({ id, projects }) => setEnvironmentProjects(id, projects));
  handle('http:env-delete', async ({ id }) => {
    await removeEnvironment(id);
    engine.forgetCookies(id);
  });

  const runner = createRequestRunner({
    engine,
    openEnvironment: openForSending,
    grantedFiles: FileGrants.pathsOf,
    allowOrigin,
    log,
    userAgent: `Darang/${app.getVersion()}`
  });
  handle('http:env-test', async change =>
    runner.test(await openChanged(change), FileGrants.whileEditing(change.id))
  );
  handle('http:send', request => runner.send(request));
  handle('http:answer', answer => runner.answer(answer));
  handle('http:cancel', async ({ sendId }) => runner.cancel(sendId));
  handle('http:preview', request => runner.preview(request));

  handle('http:cookies-list', ({ environmentId }) =>
    engine.call('cookies', { jarId: environmentId })
  );
  handle('http:cookie-reveal', ({ environmentId, cookieId }) =>
    engine.call('cookie-value', { jarId: environmentId, cookieId })
  );
  handle('http:cookies-remove', async ({ environmentId, cookieId }) =>
    engine.forgetCookies(environmentId, cookieId)
  );

  handle('http:read-body', ({ replyId, start, length }) =>
    engine.call('read', {
      replyId,
      start: start || 0,
      length: clamp(length || 0, 1, MAX_PART_BYTES)
    })
  );
  handle('http:read-image', ({ replyId }) =>
    engine.call('read-bytes', { replyId, maxBytes: MAX_IMAGE_BYTES })
  );
  handle('http:pick-file', async ({ ownerId }, event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: OpenDialogOptions = { properties: ['openFile'] };
    const { filePaths } = await (window
      ? dialog.showOpenDialog(window, options)
      : dialog.showOpenDialog(options));
    const [path] = filePaths;
    if (path !== undefined) FileGrants.pick(path, ownerId);
    return path;
  });
  handle('http:save-body', async ({ replyId, suggestedName }, event) => {
    // A path in the name would choose the folder for the user.
    const defaultPath = suggestedName.replace(/[/\\:*?"<>|\0]/g, '_');
    const window = BrowserWindow.fromWebContents(event.sender);
    const { canceled, filePath } = await (window
      ? dialog.showSaveDialog(window, { defaultPath })
      : dialog.showSaveDialog({ defaultPath }));
    if (canceled || !filePath) return false;
    await engine.call('copy', { replyId, destination: filePath });
    return true;
  });
  handle('http:discard', async ({ replyIds }) => engine.discard(replyIds));
}
