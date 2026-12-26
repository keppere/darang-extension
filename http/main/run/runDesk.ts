import { randomUUID } from 'node:crypto';
import type { HttpEnvironment } from '@ext/http/shared/environment';
import type { HttpRunStart, RunRows } from '@ext/http/shared/run/run.types';
import { startProblem } from '@ext/http/shared/run/runLimits';
import type { RequestRunner } from '../requestRunner';
import type { OpenEnvironment } from '../exchange';
import { CollectionRun, environmentIdsOf, type CollectionRunDeps } from './collectionRun';

/** A window that was reloaded lost the tabs of its reports, and never says it let go of them. */
const MAX_REPORTS = 5;
const CHANGE_INTERVAL_MS = 200;

export interface RunDeskDeps {
  sendInRun: RequestRunner['sendInRun'];
  openEnvironment(id: string): Promise<HttpEnvironment>;
  discard(replyIds: string[]): void;
  /** Called a few times a second at most. */
  onChange(runId: string): void;
  log: CollectionRunDeps['log'];
}

/** The runs and their reports, by id. In memory only, and one run per collection at a time. */
export class RunDesk {
  private readonly runs = new Map<string, CollectionRun>();
  private readonly starting = new Set<string>();
  private readonly deletedEnvironments = new Set<string>();
  private readonly changed = new Set<string>();
  private timer?: NodeJS.Timeout;
  /** Counts how often everything was closed: a run that was about to start then must not. */
  private closings = 0;

  constructor(private readonly deps: RunDeskDeps) {}

  async start(start: HttpRunStart, rows: RunRows | undefined): Promise<string> {
    const { collectionId, options } = start;
    const problem = startProblem(start, rows ? rows.rows.length : options.iterations);
    if (problem) throw new Error(problem);
    if (this.starting.has(collectionId) || this.runningOf(collectionId) !== undefined) {
      throw new Error('A run of this collection is going on. Wait for it, or cancel it first.');
    }
    this.starting.add(collectionId);
    const { closings } = this;
    const environmentIds = [...environmentIdsOf(start)];
    let opened: Map<string, OpenEnvironment>;
    try {
      const all = await Promise.all(
        environmentIds.map(async id => ({ id, environment: await this.deps.openEnvironment(id) }))
      );
      opened = new Map(all.map(one => [one.id, one]));
    } finally {
      this.starting.delete(collectionId);
    }
    const isDeleted = environmentIds.some(id => this.deletedEnvironments.has(id));
    if (closings !== this.closings || isDeleted)
      throw new Error('The run was stopped before it began.');
    const runId = randomUUID();
    const run = new CollectionRun(
      { start, opened, rows },
      {
        sendInRun: this.deps.sendInRun,
        discard: this.deps.discard,
        log: this.deps.log,
        onChange: () => this.noteChange(runId)
      }
    );
    this.runs.set(runId, run);
    this.dropOldReports();
    void run.run().then(() => this.dropOldReports());
    return runId;
  }

  get = (runId: string): CollectionRun | undefined => this.runs.get(runId);

  private runningOf(collectionId: string): string | undefined {
    return [...this.runs].find(
      ([, { info, isRunning }]) => isRunning && info.collectionId === collectionId
    )?.[0];
  }

  find(collectionId: string, folderId: string | undefined) {
    const own = [...this.runs]
      .reverse()
      .find(([, { info }]) => info.collectionId === collectionId && info.folderId === folderId);
    return { runId: own?.[0], runningId: this.runningOf(collectionId) };
  }

  discard(runId: string): void {
    this.runs.get(runId)?.close();
    this.runs.delete(runId);
    this.changed.delete(runId);
  }

  private dropOldReports(): void {
    const ended = [...this.runs].filter(([, { isRunning }]) => !isRunning).map(([id]) => id);
    for (const id of ended.slice(0, Math.max(0, ended.length - MAX_REPORTS))) this.discard(id);
  }

  /** For an environment that was deleted: ends its runs. */
  stopEnvironment(environmentId: string): void {
    this.deletedEnvironments.add(environmentId);
    for (const run of this.runs.values()) {
      if (environmentIdsOf(run.info).has(environmentId)) run.cancel();
    }
  }

  /** Ends every run and forgets every report. */
  closeAll(): void {
    this.closings++;
    for (const runId of [...this.runs.keys()]) {
      this.discard(runId);
      // Whoever shows it finds out that it is gone.
      this.deps.onChange(runId);
    }
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private noteChange(runId: string): void {
    if (!this.runs.has(runId)) return;
    this.changed.add(runId);
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const ids = [...this.changed];
      this.changed.clear();
      for (const id of ids) this.deps.onChange(id);
    }, CHANGE_INTERVAL_MS);
  }
}
