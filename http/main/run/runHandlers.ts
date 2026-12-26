import { randomUUID } from 'node:crypto';
import type { ExtensionIpc } from '@host/main/ipc';
import { broadcast } from '@host/main/ipcEvents';
import { log as rootLog } from '@host/main/log';
import type { HttpEnvironment } from '@ext/http/shared/environment';
import { baseNameOf } from '@ext/http/shared/fileGrants';
import { safeFileName } from '@ext/http/shared/fileName';
import { dataPreview } from '@ext/http/shared/run/dataFile';
import { reportParts } from '@ext/http/shared/run/exportRun';
import type { HttpReply } from '@ext/http/shared/send.types';
import type { RunReadOnlyQuery } from '../checks/databaseChecks';
import type { EngineClient } from '../engineClient';
import { askForFile, askWhereToSave } from '../fileDialogs';
import type { RequestRunner } from '../requestRunner';
import { writeWholeFile } from '../wholeFile';
import { queryRunRows } from './queryRows';
import { RunDesk } from './runDesk';
import { KeptRows } from './runRows';

const log = rootLog.child('http-runs');

const FIRST_PART_BYTES = 1024 * 1024;

const FILES = {
  json: { suffix: ' report.json', filter: { name: 'JSON', extensions: ['json'] as string[] } },
  junit: { suffix: ' report.xml', filter: { name: 'JUnit XML', extensions: ['xml'] as string[] } }
} as const;

export interface RunHandlerDeps {
  engine: Pick<EngineClient, 'call' | 'discard'>;
  runner: Pick<RequestRunner, 'sendInRun'>;
  runQuery: RunReadOnlyQuery;
  openEnvironment(id: string): Promise<HttpEnvironment>;
}

export interface Runs {
  stopEnvironment(environmentId: string): void;
  closeAll(): void;
}

/** The runs of collections: their channels, and what stops them. */
export function registerRunHandlers(
  handle: ExtensionIpc['handle'],
  { engine, runner, runQuery, openEnvironment }: RunHandlerDeps
): Runs {
  const keptRows = new KeptRows();
  const desk = new RunDesk({
    sendInRun: runner.sendInRun,
    openEnvironment,
    discard: engine.discard,
    onChange: runId => broadcast('http:run-changed', { runId }),
    log
  });

  handle('http:run-pick-data', async (_request, event) => {
    const path = await askForFile(event.sender, [
      { name: 'CSV or JSON', extensions: ['csv', 'tsv', 'json', 'jsonl', 'ndjson', 'txt'] },
      { name: 'All files', extensions: ['*'] }
    ]);
    if (path === undefined) return undefined;
    const parsed = await engine.call('read-data', { path });
    if (!parsed.ok) throw new Error(parsed.message);
    const dataId = randomUUID();
    keptRows.keep(dataId, parsed.data);
    return dataPreview(dataId, baseNameOf(path), parsed.data);
  });
  handle('http:run-query-data', async query => {
    const rows = await queryRunRows(query, runQuery);
    const dataId = randomUUID();
    keptRows.keep(dataId, rows);
    return { ...dataPreview(dataId, 'Database query', rows), isFromQuery: true };
  });
  handle('http:run-forget-data', async ({ dataId }) => keptRows.forget(dataId));

  handle('http:run-start', async start => ({
    runId: await desk.start(
      start,
      start.dataId === undefined ? undefined : keptRows.get(start.dataId)
    )
  }));
  handle('http:run-read', async ({ runId, from }) =>
    desk.get(runId)?.read(Math.max(0, Math.trunc(from) || 0))
  );
  handle('http:run-answer', async ({ runId, ...answer }) => desk.get(runId)?.answer(answer));
  handle('http:run-cancel', async ({ runId }) => desk.get(runId)?.cancel());
  handle('http:run-discard', async ({ runId }) => desk.discard(runId));
  handle('http:run-find', async ({ collectionId, folderId }) => desk.find(collectionId, folderId));

  handle('http:run-reply', async ({ runId, entry }): Promise<HttpReply | undefined> => {
    const reply = desk.get(runId)?.replyOf(entry);
    if (!reply?.body.isText || reply.body.size === 0) return reply;
    const { replyId, body } = reply;
    const firstPart = await engine.call('read', { replyId, start: 0, length: FIRST_PART_BYTES });
    return { ...reply, body: { ...body, firstPart } };
  });

  handle('http:run-export', async ({ runId, format }, event) => {
    const ended = desk.get(runId)?.ended();
    if (!ended) throw new Error('There is no report to save. Run it again.');
    const { suffix, filter } = FILES[format];
    const name = safeFileName(ended.info.folderName ?? ended.info.name, 'collection');
    const path = await askWhereToSave(event.sender, name + suffix, { filters: [filter] });
    if (path === undefined) return false;
    await writeWholeFile(path, reportParts(ended, format));
    return true;
  });

  return {
    stopEnvironment: id => desk.stopEnvironment(id),
    closeAll() {
      desk.closeAll();
      keptRows.clear();
    }
  };
}
