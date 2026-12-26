import { errorMessage } from '@shared/utils/errors';
import { sleep, untilAborted } from '@shared/utils/async';
import type { Logger } from '@shared/utils/logger';
import type { EndedRun } from '@ext/http/shared/run/exportRun';
import type {
  HttpRunAnswer,
  HttpRunAsk,
  HttpRunEntry,
  HttpRunInfo,
  HttpRunPage,
  HttpRunRequest,
  HttpRunStart,
  HttpRunState,
  HttpRunTotals,
  RunRows
} from '@ext/http/shared/run/run.types';
import { verdictOf } from '@ext/http/shared/run/verdict';
import type { HttpAsk, HttpReply } from '@ext/http/shared/send.types';
import type { Answer } from '../conversations';
import type { FinalOutcome, OpenEnvironment } from '../exchange';
import type { RequestRunner, SendInRun } from '../requestRunner';
import { OutdatedValues } from './outdatedValues';
import { RunApprovals } from './runApprovals';

/** Characters of all failures and notes. A long run would otherwise fill the memory. */
export const MAX_DETAIL_CHARS = 20_000_000;
export const MAX_KEPT_REPLIES = 20;
const MAX_KEPT_REPLY_BYTES = 10 * 1024 * 1024;
const PAGE_ENTRIES = 2000;
/** Before the engine gives up its own wait after ten minutes: an answer that came later would find no question. */
const ANSWER_TIMEOUT_MS = 9 * 60_000;

export interface CollectionRunDeps {
  sendInRun: RequestRunner['sendInRun'];
  discard(replyIds: string[]): void;
  /** There is more to read. Called often. */
  onChange(): void;
  log: Pick<Logger, 'error'>;
}

export interface CollectionRunInput {
  start: HttpRunStart;
  /** Every environment it uses, by id. */
  opened: ReadonlyMap<string, OpenEnvironment>;
  rows: RunRows | undefined;
}

const lengthOf = ({ failure, notes }: Pick<HttpRunEntry, 'failure' | 'notes'>): number =>
  failure || notes ? JSON.stringify([failure, notes]).length : 0;

/** The user allowed it for the environment, and the run has a copy of that. */
function allow(opened: OpenEnvironment | undefined, origin: string): void {
  if (!opened) return;
  const { environment } = opened;
  opened.environment = { ...environment, allowedOrigins: [...environment.allowedOrigins, origin] };
}

/** The environments that the requests of a run are sent in. */
export const environmentIdsOf = ({
  environmentId,
  requests
}: Pick<HttpRunStart | HttpRunInfo, 'environmentId'> & {
  requests: readonly Pick<HttpRunRequest, 'environment'>[];
}): Set<string> =>
  new Set(requests.flatMap(({ environment }) => environment?.id ?? environmentId ?? []));

/** One run: sends its requests one after another, and holds its report. */
export class CollectionRun {
  readonly info: HttpRunInfo;
  private state: HttpRunState = 'running';
  private endedAt?: number;
  private deletedEnvironment?: string;
  private readonly controller = new AbortController();
  private readonly entries: HttpRunEntry[] = [];
  private readonly totals: HttpRunTotals;
  /** What the user said about an address counts for one environment. */
  private readonly approvals = new Map<string | undefined, RunApprovals>();
  private readonly replies = new Map<number, HttpReply>();
  private readonly outdated = new OutdatedValues();
  private detailChars = 0;
  private question?: { ask: HttpRunAsk; settle(answer: Answer): void };
  private nextAskId = 0;

  constructor(
    private input: CollectionRunInput,
    private readonly deps: CollectionRunDeps
  ) {
    const { start, rows } = input;
    const { collectionId, folderId, name, folderName, environmentId, environmentName } = start;
    const iterations = rows ? rows.rows.length : start.options.iterations;
    this.info = {
      collectionId,
      folderId,
      name,
      folderName,
      environmentId,
      environmentName,
      requests: start.requests.map(({ id, name: requestName, path, request, environment }) => ({
        id,
        name: requestName,
        path,
        environment,
        method: request.method.trim().toUpperCase()
      })),
      iterations,
      startedAt: Date.now()
    };
    this.totals = {
      planned: start.requests.length * iterations,
      passed: 0,
      failed: 0,
      checksPassed: 0,
      checksFailed: 0
    };
  }

  get isRunning(): boolean {
    return this.state === 'running';
  }

  /** Runs to the end. Never rejects. */
  async run(): Promise<void> {
    try {
      this.end(await this.sendAll());
    } catch (err) {
      // What a request does wrong is in its entry.
      if (!this.controller.signal.aborted) {
        this.deps.log.error('A run ended early', { reason: errorMessage(err) });
      }
      this.end('cancelled');
    }
    // The report stays, and needs neither the secrets nor the rows.
    this.input = { ...this.input, opened: new Map(), rows: undefined };
  }

  private async sendAll(): Promise<HttpRunState> {
    const { start, rows } = this.input;
    const { pauseMs, stopsAtFailure } = start.options;
    const { signal } = this.controller;
    for (let iteration = 1; iteration <= this.info.iterations; iteration++) {
      const values = rows?.rows[iteration - 1];
      const row = rows && new Map(rows.columns.map((column, at) => [column, values?.[at]]));
      for (const [index, request] of start.requests.entries()) {
        if (pauseMs > 0 && this.entries.length > 0) await sleep(pauseMs, signal);
        const outcome = await this.send(request, { row, iteration });
        this.add(outcome, request, { iteration, request: index });
        if (stopsAtFailure && this.totals.failed > 0) {
          return this.entries.length < this.totals.planned ? 'stopped' : 'finished';
        }
      }
    }
    return 'finished';
  }

  private async send(
    { id, name, request, checks, captures, scripts, values, environment }: HttpRunRequest,
    { row, iteration }: { row: SendInRun['row']; iteration: number }
  ): Promise<FinalOutcome> {
    const { signal } = this.controller;
    signal.throwIfAborted();
    const { start } = this.input;
    const { collectionId, collectionVariables, maxBodyBytes } = start;
    const environmentId = environment?.id ?? start.environmentId;
    const opened = environmentId === undefined ? undefined : this.input.opened.get(environmentId);
    if (environmentId !== undefined && !opened) {
      throw new Error('The environment of a request was not opened.');
    }
    const sending = this.deps.sendInRun(
      {
        requestId: id,
        name,
        request,
        checks,
        captures,
        scripts,
        collectionId,
        collectionVariables,
        values,
        maxBodyBytes
      },
      {
        turn: { signal, ask: ask => this.ask(ask, { opened, name: environment?.name }) },
        // A copy: remembering an address changes it.
        opened: opened && { ...opened },
        row,
        iteration,
        outdated: this.outdated
      }
    );
    try {
      const outcome = await untilAborted(sending, signal);
      signal.throwIfAborted();
      return outcome;
    } catch (err) {
      if (!signal.aborted) return { kind: 'failed', message: errorMessage(err), hops: [] };
      // It ends in a moment, and nobody else takes what it brings.
      sending.then(
        outcome => this.discardReply(outcome),
        () => undefined
      );
      throw err;
    }
  }

  private discardReply(outcome: FinalOutcome): void {
    if (outcome.kind === 'reply') this.deps.discard([outcome.reply.replyId]);
  }

  private add(
    outcome: FinalOutcome,
    { request }: HttpRunRequest,
    place: Pick<HttpRunEntry, 'iteration' | 'request'>
  ): void {
    const { failsOnErrorStatus } = this.input.start.options;
    const verdict = verdictOf(outcome, { request, failsOnErrorStatus });
    const entry: HttpRunEntry = { ...place, ...verdict };
    const chars = lengthOf(entry);
    if (this.detailChars + chars > MAX_DETAIL_CHARS) {
      entry.failure &&= { kind: entry.failure.kind, isCut: true };
      entry.notes = undefined;
    } else {
      this.detailChars += chars;
    }
    if (outcome.kind === 'reply') {
      if (entry.failure && this.mayKeep(outcome.reply)) {
        const { body } = outcome.reply;
        // The start of the body is read again when somebody looks.
        this.replies.set(this.entries.length, {
          ...outcome.reply,
          body: { ...body, firstPart: undefined }
        });
        entry.failure.hasReply = true;
      } else {
        this.discardReply(outcome);
      }
    }
    this.totals[entry.failure ? 'failed' : 'passed']++;
    this.totals.checksPassed += entry.checksPassed ?? 0;
    this.totals.checksFailed += entry.checksFailed ?? 0;
    this.entries.push(entry);
    this.deps.onChange();
  }

  private mayKeep({ body }: HttpReply): boolean {
    return this.replies.size < MAX_KEPT_REPLIES && body.size <= MAX_KEPT_REPLY_BYTES;
  }

  private approvalsIn(opened: OpenEnvironment | undefined): RunApprovals {
    const known = this.approvals.get(opened?.id) ?? new RunApprovals();
    this.approvals.set(opened?.id, known);
    return known;
  }

  private async ask(
    ask: HttpAsk,
    { opened, name }: { opened: OpenEnvironment | undefined; name?: string }
  ): Promise<Answer> {
    const approvals = this.approvalsIn(opened);
    const known = approvals.decide(ask);
    if (known !== undefined) return { isAllowed: known };
    const { signal } = this.controller;
    const { promise, resolve } = Promise.withResolvers<Answer>();
    this.question = {
      ask: { ...ask, askId: this.nextAskId++, environmentName: name },
      settle: resolve
    };
    this.deps.onChange();
    const timer = setTimeout(() => resolve({ isAllowed: false }), ANSWER_TIMEOUT_MS);
    try {
      const answer = await untilAborted(promise, signal);
      approvals.note(ask, answer);
      if (answer.isAllowed && answer.shouldRemember && ask.canRemember) allow(opened, ask.origin);
      return answer;
    } finally {
      clearTimeout(timer);
      this.question = undefined;
      this.deps.onChange();
    }
  }

  /** An answer to another question than the one that waits is too late, and counts for nothing. */
  answer({ askId, isAllowed, shouldRemember }: Omit<HttpRunAnswer, 'runId'>): void {
    if (this.question?.ask.askId === askId) this.question.settle({ isAllowed, shouldRemember });
  }

  cancel(): void {
    if (!this.isRunning) return;
    this.controller.abort(new Error('The run was cancelled.'));
    this.end('cancelled');
  }

  /** Ends it when it uses an environment that was deleted. */
  cancelWithout(environmentId: string): void {
    if (!this.isRunning || !environmentIdsOf(this.info).has(environmentId)) return;
    const { requests, environmentName } = this.info;
    const own = requests.find(({ environment }) => environment?.id === environmentId)?.environment;
    this.deletedEnvironment = own?.name ?? environmentName;
    this.cancel();
  }

  /** Stops it, and lets go of the replies it kept. */
  close(): void {
    this.cancel();
    const replyIds = [...this.replies.values()].map(({ replyId }) => replyId);
    this.replies.clear();
    if (replyIds.length > 0) this.deps.discard(replyIds);
  }

  private end(state: HttpRunState): void {
    if (!this.isRunning) return;
    this.state = state;
    this.endedAt = Date.now();
    this.deps.onChange();
  }

  read(from: number): HttpRunPage {
    const entries = this.entries.slice(from, from + PAGE_ENTRIES);
    return {
      info: from === 0 ? this.info : undefined,
      state: this.state,
      deletedEnvironment: this.deletedEnvironment,
      endedAt: this.endedAt,
      totals: { ...this.totals },
      ask: this.question?.ask,
      entries,
      hasMore: from + entries.length < this.entries.length
    };
  }

  /** The reply of a failed request, without the start of its body. */
  replyOf(entry: number): HttpReply | undefined {
    return this.replies.get(entry);
  }

  /** For a file. `undefined` while it goes on. */
  ended(): EndedRun | undefined {
    if (this.endedAt === undefined) return undefined;
    return {
      info: this.info,
      state: this.state,
      endedAt: this.endedAt,
      totals: this.totals,
      entries: this.entries,
      checks: this.input.start.requests.map(({ checks = [] }) => checks)
    };
  }
}
