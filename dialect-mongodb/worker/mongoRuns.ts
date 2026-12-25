// ──────────────────────────────────────────────
// mongoRuns.ts: every operation runs in a session of its own, so that Stop can end it on the server.
//
// A STOP MUST NEVER REACH A LATER RUN. The driver keeps ended sessions and gives the next operation the same session id,
// so a kill that arrives late would end someone else's write halfway. Three rules keep them apart:
//   - a session is ended only when the driver call and every kill sent for it have settled;
//   - a Stop for a run that has settled sends nothing;
//   - when a kill got no answer, the server may still act on it, so that session is never used again.
//
// The driver's own `signal` is no Stop: it drops our connection, and the server goes on with a write.
// ──────────────────────────────────────────────

import { randomUUID } from 'node:crypto';
import {
  MongoServerError,
  type ClientSession,
  type MongoClient,
  type ServerSessionId
} from 'mongodb';
import { sleep } from '@shared/utils/async';
import { mongoError } from '@ext/dialect-mongodb/shared';

export const DEFAULT_MAX_TIME_MS = 60_000;

/**
 * For writes of many documents and index builds that the user can stop: a clock would leave them half done. Whatever
 * has no Stop in the window keeps its limit, or nothing would ever end it.
 */
export const NO_TIME_LIMIT = 'none';

/** How a server took a kill. Without an answer it may still carry it out. */
export type MongoKillReply = 'killed' | 'refused' | 'unanswered';

/** Ends a run on the server, over connections of its own: the run's may all be busy. */
export interface MongoRunKiller {
  killSession(id: ServerSessionId): Promise<MongoKillReply>;
  /** Finds the run's operations by its comment and kills those, where `killSession` is refused or did not help. */
  killByComment(comment: string): Promise<void>;
  close(): Promise<void>;
}

/** What each driver call of a run must carry. */
export interface MongoRunCallOptions {
  readonly session: ClientSession;
  readonly comment: string;
  /** Absent with `NO_TIME_LIMIT`. */
  readonly maxTimeMS?: number;
}

export interface MongoRun {
  /** The options of the next driver call. Throws once the run is stopped, so that nothing more is sent. */
  options(): MongoRunCallOptions;
}

export interface MongoRunSettings {
  /** Aborting it stops the run on the server. */
  readonly signal?: AbortSignal;
  /** For each driver call, not for the whole run. */
  readonly maxTimeMs?: number | typeof NO_TIME_LIMIT;
}

export interface MongoStopTiming {
  /** How long a killed run may take to end before it is killed again: the kill may have come before the command. */
  readonly retryMs: number;
  /** After this, Stop is reported as not confirmed. */
  readonly giveUpMs: number;
  /** How long closing the connection waits for its runs to stop. */
  readonly closeMs: number;
}

const STOP_TIMING: MongoStopTiming = { retryMs: 500, giveUpMs: 15_000, closeMs: 2_000 };

function stoppedError(): Error {
  return mongoError('MONGO_STOPPED', 'Stopped.');
}

class ActiveRun implements MongoRun {
  isSettled = false;
  hasUnansweredKill = false;
  stopping: Promise<void> | undefined;
  settled: Promise<void> = Promise.resolve();
  readonly comment = `darang:${randomUUID()}`;

  constructor(
    readonly session: ClientSession,
    private readonly limit: Pick<MongoRunCallOptions, 'maxTimeMS'>
  ) {}

  options(): MongoRunCallOptions {
    if (this.stopping) throw stoppedError();
    return { session: this.session, comment: this.comment, ...this.limit };
  }

  /** Runs the work, from the next microtask on, so that no Stop comes before its listener. Notes when it is over. */
  start<T>(work: (run: MongoRun) => Promise<T>): Promise<T> {
    const result = Promise.resolve().then(() => work(this));
    const settle = () => {
      this.isSettled = true;
    };
    this.settled = result.then(settle, settle);
    return result;
  }

  async settlesWithin(ms: number): Promise<boolean> {
    const timer = new AbortController();
    try {
      await Promise.race([this.settled, sleep(ms, timer.signal).catch(() => {})]);
      return this.isSettled;
    } finally {
      timer.abort();
    }
  }
}

export class MongoRuns {
  private readonly active = new Set<ActiveRun>();
  private isClosed = false;

  constructor(
    private readonly client: Pick<MongoClient, 'startSession'>,
    private readonly killer: MongoRunKiller,
    private readonly timing: MongoStopTiming = STOP_TIMING
  ) {}

  /**
   * Runs `work`, whose driver calls all take `run.options()`; it must close its cursors before it returns. A stopped
   * run rejects with `MONGO_STOPPED`, or with `MONGO_STOP_UNCONFIRMED` when it may still be running on the server. If it
   * finished before the Stop took hold, its result counts.
   */
  async run<T>(
    work: (run: MongoRun) => Promise<T>,
    { signal, maxTimeMs = DEFAULT_MAX_TIME_MS }: MongoRunSettings = {}
  ): Promise<T> {
    if (signal?.aborted || this.isClosed) throw stoppedError();
    const run = new ActiveRun(
      this.client.startSession(),
      maxTimeMs === NO_TIME_LIMIT ? {} : { maxTimeMS: maxTimeMs }
    );
    this.active.add(run);
    let giveUp: (reason: Error) => void = () => {};
    const unconfirmed = new Promise<never>((_resolve, reject) => {
      giveUp = reject;
    });
    const onAbort = () => {
      void this.stop(run).then(isOver => {
        if (isOver) return;
        giveUp(
          mongoError(
            'MONGO_STOP_UNCONFIRMED',
            'The server did not confirm the stop. The operation may still be running.'
          )
        );
      });
    };
    const result = run.start(work);
    void this.release(run);
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await Promise.race([result, unconfirmed]);
    } catch (err) {
      throw run.stopping && err instanceof MongoServerError ? stoppedError() : err;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Stops what is running, waits for it a moment and closes the connections used for that. */
  async close(): Promise<void> {
    this.isClosed = true;
    await Promise.all(
      [...this.active].map(run => {
        void this.stop(run);
        return run.settlesWithin(this.timing.closeMs);
      })
    );
    await this.killer.close();
  }

  /** Whether the run is over. */
  private async stop(run: ActiveRun): Promise<boolean> {
    if (!run.isSettled) {
      run.stopping ??= this.killUntilSettled(run);
      await run.stopping;
    }
    return run.isSettled;
  }

  private async killUntilSettled(run: ActiveRun): Promise<void> {
    const deadline = Date.now() + this.timing.giveUpMs;
    while (!run.isSettled && Date.now() < deadline) {
      const reply = await this.killSession(run);
      if (reply === 'killed' && (await run.settlesWithin(this.timing.retryMs))) return;
      if (run.isSettled) return;
      await this.killer.killByComment(run.comment).catch(() => {});
      await run.settlesWithin(this.timing.retryMs);
    }
  }

  private async killSession(run: ActiveRun): Promise<MongoKillReply> {
    const { id } = run.session;
    if (!id) return 'refused';
    const reply = await this.killer.killSession(id).catch((): MongoKillReply => 'unanswered');
    if (reply === 'unanswered') run.hasUnansweredKill = true;
    return reply;
  }

  /** Gives the session back once nothing sent for it can still arrive. */
  private async release(run: ActiveRun): Promise<void> {
    await run.settled;
    await run.stopping;
    // The driver never reuses a session marked dirty.
    if (run.hasUnansweredKill) run.session.serverSession.isDirty = true;
    await run.session.endSession().catch(() => {});
    this.active.delete(run);
  }
}
