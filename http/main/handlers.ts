import {
  app,
  BrowserWindow,
  dialog,
  shell,
  type OpenDialogOptions,
  type WebContents
} from 'electron';
import type { ExtensionIpc } from '@host/main/ipc';
import { log as rootLog } from '@host/main/log';
import { clamp } from '@shared/utils/math';
// The `http:` channels this file registers, merged into IpcChannels.
import type {} from '../shared/ipc';
import type { EngineClient } from './engineClient';
import {
  addSecrets,
  allowOrigin,
  listEnvironments,
  openChanged,
  openForSending,
  removeEnvironment,
  saveEnvironment,
  setEnvironmentProjects
} from './environmentStore';
import { certificateProblems } from '../shared/fileGrants';
import { createExchange, createOriginMemory } from './exchange';
import { FileGrants } from './fileGrants';
import { clearHistory, createRequestHistory, listHistory, readHistory } from './requestHistory';
import { createRequestRunner } from './requestRunner';
import { createSignIns } from './signIn';
import { createTokens } from './tokens';
import { createTokenStore } from './tokenStore';

const log = rootLog.child('http');

const MAX_PART_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

/** Where to save a file, asked over the window that wants it. `undefined` when the user dismissed it. */
async function askWhereToSave(
  sender: WebContents,
  suggestedName: string
): Promise<string | undefined> {
  // A path in the name would choose the folder for the user.
  const defaultPath = suggestedName.replace(/[/\\:*?"<>|\0]/g, '_');
  const window = BrowserWindow.fromWebContents(sender);
  const { canceled, filePath } = await (window
    ? dialog.showSaveDialog(window, { defaultPath })
    : dialog.showSaveDialog({ defaultPath }));
  return canceled || !filePath ? undefined : filePath;
}

/** Answers with what stops everything these handlers have running. */
export function registerHttpHandlers(
  { handle }: ExtensionIpc,
  engine: EngineClient
): { cancelAll(): void } {
  handle('http:env-list', () => listEnvironments());
  handle('http:env-save', change => saveEnvironment(change));
  handle('http:env-set-projects', ({ id, projects }) => setEnvironmentProjects(id, projects));
  handle('http:env-delete', async ({ id }) => {
    await removeEnvironment(id);
    engine.forgetCookies(id);
  });

  handle('http:env-add-secrets', request => addSecrets(request));

  const rememberOrigin = createOriginMemory(allowOrigin, log);
  const sendThroughEngine = createExchange({
    engine,
    rememberOrigin,
    userAgent: `Darang/${app.getVersion()}`
  });
  const signIns = createSignIns({
    tokens: createTokens({ engine, sendThroughEngine, store: createTokenStore() }),
    openEnvironment: openForSending,
    problemsOf: ({ id, environment }) =>
      certificateProblems(environment.network, FileGrants.ofEnvironment(id)),
    rememberOrigin,
    openPage: url =>
      shell.openExternal(url).catch(() => {
        throw new Error('The sign-in page could not be opened in your browser.');
      })
  });
  const runner = createRequestRunner({
    engine,
    sendThroughEngine,
    signIns,
    openEnvironment: openForSending,
    history: createRequestHistory(log),
    grantedFiles: FileGrants
  });
  handle('http:env-test', async change =>
    runner.test(await openChanged(change), FileGrants.whileEditing(change.id))
  );
  handle('http:send', (request, event) => {
    const { download } = request;
    return runner.send(
      request,
      download && (() => askWhereToSave(event.sender, download.suggestedName))
    );
  });
  handle('http:answer', answer => runner.answer(answer));
  handle('http:cancel', async ({ sendId }) => {
    runner.cancel(sendId);
    signIns.cancel(sendId);
  });
  handle('http:oauth-start', request => signIns.start(request));
  handle('http:oauth-answer', answer => signIns.answer(answer));
  handle('http:oauth-status', target => signIns.status(target));
  handle('http:oauth-clear', target => signIns.forget(target));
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

  handle('http:open-body-view', ({ replyId, view }) => engine.call('open-view', { replyId, view }));
  handle('http:index-body', ({ replyId, from }) =>
    engine.call('index', { id: replyId, from: from || 0 })
  );
  handle('http:search-body', ({ replyId, from, query }) =>
    engine.call('search', { id: replyId, from: from || 0, query })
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
  handle('http:pick-file', async ({ requestId }, event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: OpenDialogOptions = { properties: ['openFile'] };
    const { filePaths } = await (window
      ? dialog.showOpenDialog(window, options)
      : dialog.showOpenDialog(options));
    const [path] = filePaths;
    if (path !== undefined) FileGrants.pick(path, requestId);
    return path;
  });
  handle('http:save-body', async ({ replyId, suggestedName }, event) => {
    const filePath = await askWhereToSave(event.sender, suggestedName);
    if (filePath === undefined) return false;
    await engine.call('copy', { replyId, destination: filePath });
    return true;
  });
  handle('http:discard', async ({ replyIds }) => engine.discard(replyIds));

  handle('http:history-list', filter => listHistory(filter));
  handle('http:history-get', ({ id }) => readHistory(id));
  handle('http:history-clear', filter => clearHistory(filter));

  return {
    cancelAll() {
      runner.cancelAll();
      signIns.cancelAll();
    }
  };
}
