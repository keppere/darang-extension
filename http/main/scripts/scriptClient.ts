import type { UtilityProcess } from 'electron';
import { isRecord } from '@shared/utils/guards';
import type { Logger } from '@shared/utils/logger';
import type {
  ScriptBody,
  ScriptFailure,
  ScriptInput,
  ScriptOutcome
} from '@ext/http/shared/scripts/script.types';
import { SCRIPT_KILL_MARGIN_MS, SCRIPT_LIMITS } from '@ext/http/shared/scripts/scriptLimits';
import { readScriptOutcome } from './readOutcome';

export interface ScriptClient {
  /**
   * Runs a script when those before it have ended. Whatever the script does is an outcome; it rejects only when
   * `signal` aborts, with its reason, or when the client is closed.
   */
  run(input: ScriptInput, signal?: AbortSignal): Promise<ScriptOutcome>;
  /** Stops everything. The next script starts a new process. */
  close(): void;
}

export interface ScriptClientDeps {
  fork(): UtilityProcess;
  log: Logger;
}

const START_MS = 30_000;
/** A run of a folder sends its scripts one after another, so the process stays for the next one. */
const IDLE_MS = 60_000;

interface Job {
  input: ScriptInput;
  signal?: AbortSignal;
  resolve(outcome: ScriptOutcome): void;
  reject(reason: unknown): void;
}

interface ScriptProcess {
  child: UtilityProcess;
  isReady: boolean;
}

const failure = (message: string): ScriptFailure => ({
  status: 'failed',
  message,
  checks: [],
  logs: []
});

const fitting = (body: ScriptBody): ScriptBody =>
  'text' in body && body.text.length > SCRIPT_LIMITS.body
    ? {
        problem: `The body is too long for a script, which can read ${SCRIPT_LIMITS.body.toLocaleString('en')} characters.`
      }
    : body;

/** The input with bodies a script can hold. */
function fittingInput(input: ScriptInput): ScriptInput {
  const { request } = input;
  const fitted = { ...request, ...(request.body ? { body: fitting(request.body) } : {}) };
  return input.phase === 'after'
    ? { ...input, request: fitted, reply: { ...input.reply, body: fitting(input.reply.body) } }
    : { ...input, request: fitted };
}

/** Runs scripts in a process of their own, one at a time. It is started for the first one and ends when idle. */
export function createScriptClient({ fork, log }: ScriptClientDeps): ScriptClient {
  const waiting: Job[] = [];
  let current: Job | undefined;
  let running: ScriptProcess | undefined;
  /** For whatever the process does now: start, run a script, or nothing. */
  let timer: ReturnType<typeof setTimeout> | undefined;

  function after(ms: number, act: () => void): void {
    clearTimeout(timer);
    timer = setTimeout(act, ms);
  }

  function kill(): void {
    clearTimeout(timer);
    const killed = running;
    running = undefined;
    killed?.child.kill();
  }

  function finish(outcome: ScriptOutcome): void {
    const finished = current;
    current = undefined;
    finished?.resolve(outcome);
    next();
  }

  function killAndFail(message: string): void {
    kill();
    finish(failure(message));
  }

  function send({ child }: ScriptProcess, { input }: Job): void {
    after(SCRIPT_LIMITS.timeMs + SCRIPT_KILL_MARGIN_MS, () => {
      log.warn('a script did not stop at its time limit');
      killAndFail(
        `The script was stopped: it ran for more than ${SCRIPT_LIMITS.timeMs / 1000} seconds.`
      );
    });
    try {
      child.postMessage(input);
    } catch (err) {
      log.error('a script could not be handed over', err);
      killAndFail('The script could not be run. Try again.');
    }
  }

  function onMessage(from: ScriptProcess, message: unknown): void {
    // One that was killed can have sent something before.
    if (from !== running) return;
    const type = isRecord(message) ? message.type : undefined;
    if (type === 'ready' && !from.isReady) {
      from.isReady = true;
      if (current) send(from, current);
      return;
    }
    const outcome =
      type === 'outcome' && from.isReady && current && isRecord(message)
        ? readScriptOutcome(message.outcome, current.input)
        : undefined;
    if (outcome) {
      finish(outcome);
      return;
    }
    log.error('the script process sent something unexpected');
    killAndFail('The script was stopped: it did something it cannot do.');
  }

  function start(): ScriptProcess {
    const started: ScriptProcess = { child: fork(), isReady: false };
    started.child.on('message', (message: unknown) => onMessage(started, message));
    // Without a listener, the event is an uncaught error in main.
    started.child.on('error', type => log.error('the script process failed', { type }));
    started.child.once('exit', code => {
      if (running !== started) return;
      running = undefined;
      clearTimeout(timer);
      log.warn('the script process ended', { code });
      if (current) finish(failure('The process that runs scripts ended. Try again.'));
    });
    // Ending one that has not begun does nothing, and nobody holds it afterwards.
    started.child.once('spawn', () => {
      if (running !== started) started.child.kill();
    });
    after(START_MS, () => killAndFail('The process that runs scripts did not start.'));
    return started;
  }

  function next(): void {
    if (current) return;
    // One signal can stop many: those that did not hear of it yet are not begun.
    const index = waiting.findIndex(({ signal }) => !signal?.aborted);
    [current] = index === -1 ? [] : waiting.splice(index, 1);
    if (!current) {
      if (running) after(IDLE_MS, kill);
      return;
    }
    if (running) {
      if (running.isReady) send(running, current);
      return;
    }
    try {
      running = start();
    } catch (err) {
      log.error('the script process could not be started', err);
      finish(failure('The process that runs scripts did not start.'));
    }
  }

  return {
    run(input, signal) {
      if (signal?.aborted) return Promise.reject(signal.reason);
      if (input.code.length > SCRIPT_LIMITS.code) {
        return Promise.resolve(
          failure(`A script has at most ${SCRIPT_LIMITS.code.toLocaleString('en')} characters.`)
        );
      }
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          job.reject(signal?.reason);
          if (job === current) {
            current = undefined;
            kill();
            next();
          } else {
            const index = waiting.indexOf(job);
            if (index !== -1) waiting.splice(index, 1);
          }
        };
        const settled = () => signal?.removeEventListener('abort', onAbort);
        const job: Job = {
          input: fittingInput(input),
          signal,
          resolve(outcome) {
            settled();
            resolve(outcome);
          },
          reject(reason) {
            settled();
            reject(reason);
          }
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        waiting.push(job);
        next();
      });
    },
    close() {
      kill();
      const stopped = [...(current ? [current] : []), ...waiting.splice(0)];
      current = undefined;
      for (const job of stopped) job.reject(new Error('The script was stopped.'));
    }
  };
}
