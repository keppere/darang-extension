import { app, clipboard, shell, type UtilityProcess } from 'electron';
import type { ExtensionIpc } from '@host/main/ipc';
import { broadcast } from '@host/main/ipcEvents';
import { log as rootLog } from '@host/main/log';
import { runReadOnlyQuery } from '@host/main/readOnlyQuery';
import { clamp } from '@shared/utils/math';
// The `http:` channels this file registers, merged into IpcChannels.
import { safeFileName } from '../shared/fileName';
import type {} from '../shared/ipc';
import { CapturedValues } from './capturedValues';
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
import { askForFile, askWhereToSave } from './fileDialogs';
import { FileGrants } from './fileGrants';
import { clearHistory, createRequestHistory, listHistory, readHistory } from './requestHistory';
import type { LiveSends } from './liveSends';
import { createRequestRunner, type RequestRunner } from './requestRunner';
import { registerRunHandlers } from './run/runHandlers';
import { AllowedScripts } from './scripts/allowedScripts';
import { createScriptClient } from './scripts/scriptClient';
import { ScriptClients } from './scripts/scriptClients';
import { createSignIns } from './signIn';
import { createTokens } from './tokens';
import { createTokenStore } from './tokenStore';
import { createTransfers } from './transfers';
import { createWidgetRows } from './widgetRows';
import { createWindowEnd } from './windowEnd';

const log = rootLog.child('http');

const MAX_PART_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

/** A place in a file, whatever the window sent. */
const offsetOf = (from: number): number => clamp(Math.trunc(from) || 0, 0, Number.MAX_SAFE_INTEGER);

/** Answers with what stops everything these handlers have running, and forgets what they hold. */
export function registerHttpHandlers(
  { handle }: ExtensionIpc,
  engine: EngineClient,
  liveSends: LiveSends,
  forkScripts: () => UtilityProcess
): { cancelAll(): void; runner: RequestRunner } {
  const captured = new CapturedValues(() => broadcast('http:captured-changed'));
  handle('http:env-list', () => listEnvironments());
  handle('http:env-save', change => saveEnvironment(change));
  handle('http:env-set-projects', ({ id, projects }) => setEnvironmentProjects(id, projects));
  handle('http:env-delete', async ({ id }) => {
    await removeEnvironment(id);
    engine.forgetCookies(id);
    runs.stopEnvironment(id);
    captured.drop(id);
  });

  handle('http:env-add-secrets', request => addSecrets(request));

  const rememberOrigin = createOriginMemory(allowOrigin, log);
  const sendThroughEngine = createExchange({
    engine,
    rememberOrigin,
    userAgent: `Darang/${app.getVersion()}`,
    captured
  });
  const signIns = createSignIns({
    tokens: createTokens({ engine, sendThroughEngine, store: createTokenStore(), captured }),
    captured,
    openEnvironment: openForSending,
    problemsOf: ({ id, environment }) =>
      certificateProblems(environment.network, FileGrants.ofEnvironment(id)),
    rememberOrigin,
    openPage: url =>
      shell.openExternal(url).catch(() => {
        throw new Error('The sign-in page could not be opened in your browser.');
      })
  });
  const scriptClients = new ScriptClients(() =>
    createScriptClient({ fork: forkScripts, log: log.child('scripts') })
  );
  const runner = createRequestRunner({
    engine,
    liveSends,
    scripts: { clientOf: id => scriptClients.of(id), isAllowed: AllowedScripts.has },
    sendThroughEngine,
    signIns,
    openEnvironment: openForSending,
    history: createRequestHistory(log),
    captured,
    runQuery: runReadOnlyQuery,
    onAsking: asking => broadcast('http:asking-database', asking),
    grantedFiles: FileGrants
  });
  const runs = registerRunHandlers(handle, {
    engine,
    runner,
    runQuery: runReadOnlyQuery,
    openEnvironment: openForSending
  });
  handle('http:env-test', async change =>
    runner.test(await openChanged(change), FileGrants.whileEditing(change.id))
  );
  // An open connection has no end of its own, and would keep its place among those that can be open.
  const watch = createWindowEnd(() => runner.cancelAll());
  handle('http:send', (request, event) => {
    watch(event.sender);
    const { download } = request;
    return runner.send(
      request,
      download && (() => askWhereToSave(event.sender, download.suggestedName))
    );
  });
  const widgetRows = createWidgetRows({ runner, engine });
  handle('http:read-rows', request => widgetRows.read(request));
  handle('http:answer', answer => runner.answer(answer));
  handle('http:cancel', async ({ sendId }) => {
    runner.cancel(sendId);
    signIns.cancel(sendId);
    widgetRows.cancel(sendId);
  });
  handle('http:live-read', ({ liveId, from }) => engine.call('live-read', { liveId, from }));
  handle('http:live-text', ({ liveId, entryId }) => engine.call('live-text', { liveId, entryId }));
  handle('http:live-send', message =>
    liveSends.send(message, { engine, captured, rememberOrigin })
  );
  handle('http:live-stop', async ({ liveId }) => engine.stopLive(liveId));
  handle('http:oauth-start', request => signIns.start(request));
  handle('http:oauth-answer', answer => signIns.answer(answer));
  handle('http:oauth-status', target => signIns.status(target));
  handle('http:oauth-clear', target => signIns.forget(target));
  handle('http:scripts-check', async ({ texts }) => texts.map(AllowedScripts.has));
  handle('http:scripts-allow', async ({ texts }) => AllowedScripts.add(texts));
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

  handle('http:captured-list', async ({ environmentId }) => captured.list(environmentId));
  handle('http:captured-reveal', async ({ environmentId, name }) =>
    captured.reveal(environmentId, name)
  );
  handle('http:captured-remove', async ({ environmentId, name }) =>
    captured.remove(environmentId, name)
  );

  handle('http:open-body-view', ({ replyId, view }) => engine.call('open-view', { replyId, view }));
  handle('http:read-table', ({ replyId, path }) => engine.call('read-table', { replyId, path }));
  handle('http:index-body', ({ replyId, from }) =>
    engine.call('index', { id: replyId, from: offsetOf(from) })
  );
  handle('http:search-body', ({ replyId, from, query }) =>
    engine.call('search', { id: replyId, from: offsetOf(from), query })
  );
  handle('http:read-body', ({ replyId, start, length }) =>
    engine.call('read', {
      replyId,
      start: offsetOf(start),
      length: clamp(length || 0, 1, MAX_PART_BYTES)
    })
  );
  handle('http:read-image', ({ replyId }) =>
    engine.call('read-bytes', { replyId, maxBytes: MAX_IMAGE_BYTES })
  );
  handle('http:pick-file', async ({ requestId }, event) => {
    const path = await askForFile(event.sender);
    if (path !== undefined) FileGrants.pick(path, requestId);
    return path;
  });
  handle('http:save-body', async ({ replyId, suggestedName }, event) => {
    const destination = await askWhereToSave(event.sender, suggestedName);
    if (destination === undefined) return false;
    await engine.call('copy', { replyId, destination });
    return true;
  });
  handle('http:discard', async ({ replyIds }) => engine.discard(replyIds));

  handle('http:history-list', filter => listHistory(filter));
  handle('http:history-get', ({ id }) => readHistory(id));
  handle('http:history-clear', filter => clearHistory(filter));
  const transfers = createTransfers({
    engine,
    saveEnvironment,
    addSecrets,
    openEnvironment: openForSending,
    copyText: text => clipboard.writeText(text),
    captured
  });
  handle('http:import-read', async ({ text }, event) => {
    if (text !== undefined) return transfers.read(text);
    const path = await askForFile(event.sender);
    return path === undefined ? undefined : transfers.readFile(path);
  });
  handle('http:import-store', request => transfers.store(request));
  handle('http:import-take', request => engine.call('import-take', request));
  handle('http:import-forget', request => engine.call('import-forget', request));
  handle('http:export-check', request => engine.call('export-check', request));
  handle('http:export-save', async ({ content, name }, event) => {
    const path = await askWhereToSave(event.sender, `${safeFileName(name, 'collection')}.json`, {
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (path === undefined) return false;
    await engine.call('export-write', { content, name, path });
    return true;
  });
  handle('http:copy-curl', request => transfers.copyCurl(request));

  return {
    runner,
    cancelAll() {
      runs.closeAll();
      runner.cancelAll();
      scriptClients.closeAll();
      signIns.cancelAll();
      widgetRows.cancelAll();
      captured.clear();
    }
  };
}
