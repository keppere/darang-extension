import { create } from 'zustand';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import type {
  HttpRunEntry,
  HttpRunInfo,
  HttpRunPage,
  HttpRunStart
} from '@ext/http/shared/run/run.types';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';
import type { RunTabPayload } from './runTabs';

/** The report of a run, as far as it was read. The run itself and its whole report are in main. */
export interface RunReport extends Omit<HttpRunPage, 'info' | 'entries' | 'hasMore'> {
  readonly runId: string;
  readonly info: HttpRunInfo;
  readonly entries: readonly HttpRunEntry[];
  /** Main has no more of it: the workspace was changed, or the extension was turned off. */
  readonly isGone?: true;
}

const log = rootLog.child('http-runs');

const useRunsStore = create<{
  /** What each tab shows the report of. */
  runIds: Readonly<Record<string, string>>;
  reports: Readonly<Record<string, RunReport>>;
}>(() => ({ runIds: {}, reports: {} }));

const keyOf = ({ collectionId, folderId = '' }: RunTabPayload): string =>
  `${collectionId}/${folderId}`;

const without = <T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([other]) => other !== key));

export const getRunReport = (tab: RunTabPayload): RunReport | undefined => {
  const { runIds, reports } = useRunsStore.getState();
  return reports[runIds[keyOf(tab)]];
};

export function useRunReport(tab: RunTabPayload): RunReport | undefined {
  const key = keyOf(tab);
  return useRunsStore(s => s.reports[s.runIds[key]]);
}

const isShown = (runId: string): boolean =>
  Object.values(useRunsStore.getState().runIds).includes(runId);

function takePage(runId: string, page: HttpRunPage | undefined): void {
  useRunsStore.setState(({ reports }) => {
    const before = reports[runId];
    if (!page) {
      if (!before) return {};
      const state = before.state === 'running' ? 'cancelled' : before.state;
      return {
        reports: {
          ...reports,
          [runId]: { ...before, state, ask: undefined, isGone: true }
        }
      };
    }
    const { info = before?.info, entries, hasMore: _, ...rest } = page;
    if (!info) return {};
    const all = before ? [...before.entries, ...entries] : entries;
    return { reports: { ...reports, [runId]: { ...rest, runId, info, entries: all } } };
  });
}

/** What is being read, and whether there was news meanwhile. */
const reading = new Map<string, { hasNews: boolean }>();

/** Reads what a run has more to tell, a part at a time. */
export async function followRun(runId: string): Promise<void> {
  if (!isShown(runId)) return;
  const other = reading.get(runId);
  if (other) {
    other.hasNews = true;
    return;
  }
  const mark = { hasNews: true };
  reading.set(runId, mark);
  try {
    let hasMore = false;
    while (hasMore || mark.hasNews) {
      mark.hasNews = false;
      const from = useRunsStore.getState().reports[runId]?.entries.length ?? 0;
      const page = await httpApi.readRun(runId, from);
      if (!isShown(runId)) return;
      takePage(runId, page);
      hasMore = page?.hasMore ?? false;
    }
  } finally {
    reading.delete(runId);
  }
}

function show(tab: RunTabPayload, runId: string): Promise<void> {
  useRunsStore.setState(({ runIds }) => ({ runIds: { ...runIds, [keyOf(tab)]: runId } }));
  return followRun(runId);
}

/** Lets go of the report of a tab, and stops its run. */
export function dropRun(tab: RunTabPayload): void {
  const key = keyOf(tab);
  const runId = useRunsStore.getState().runIds[key];
  if (runId === undefined) return;
  useRunsStore.setState(({ runIds, reports }) => ({
    runIds: without(runIds, key),
    reports: without(reports, runId)
  }));
  void bestEffort(httpApi.discardRun(runId), 'forget a report', log);
}

/** Starts a run in place of the one the tab shows. */
export async function startRun(start: HttpRunStart): Promise<void> {
  const { runId } = await httpApi.startRun(start);
  dropRun(start);
  await show(start, runId);
}

/** Shows the report the tab had before the window was loaded again. Answers with another run of its collection, if one goes on. */
export async function findRun(tab: RunTabPayload): Promise<string | undefined> {
  const { runId, runningId } = await httpApi.findRun(tab.collectionId, tab.folderId);
  if (runId !== undefined && getRunReport(tab) === undefined) await show(tab, runId);
  return runningId === runId ? undefined : runningId;
}

export async function answerRun(
  { runId, ask }: Pick<RunReport, 'runId' | 'ask'>,
  answer: { isAllowed: boolean; shouldRemember?: boolean }
): Promise<void> {
  if (!ask) return;
  await httpApi.answerRun({ runId, askId: ask.askId, ...answer });
  // It lists one more address, once the request that asked went on.
  if (answer.isAllowed && answer.shouldRemember) await useEnvironmentsStore.getState().load();
}
