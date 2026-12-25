import type { SecureContext } from 'node:tls';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import type { Logger } from '@shared/utils/logger';
import type { HttpSendOutcome } from '@ext/http/shared/send.types';
import { BodyStore } from './bodyStore';
import type {
  EngineAnswer,
  EngineCall,
  EngineCalls,
  EngineCommand,
  EngineRequest
} from './protocol';
import { RequestQueue } from './requestQueue';
import { sendRequest } from './sendRequest';

/** A question nobody answers is taken as a no. */
const ANSWER_TIMEOUT_MS = 10 * 60_000;

/** One send. It pauses at each question; whoever waits for it gets the question, then the next outcome. */
class ActiveSend {
  private readonly controller = new AbortController();
  private outcome = Promise.withResolvers<HttpSendOutcome>();
  private answered?: (isAllowed: boolean) => void;

  constructor(
    run: (send: ActiveSend, signal: AbortSignal) => Promise<HttpSendOutcome>,
    onEnd: () => void
  ) {
    const { signal } = this.controller;
    run(this, signal).then(
      outcome => {
        onEnd();
        this.outcome.resolve(outcome);
      },
      (err: unknown) => {
        onEnd();
        this.outcome.resolve(
          signal.aborted
            ? { kind: 'cancelled' }
            : { kind: 'failed', message: errorMessage(err), hops: [] }
        );
      }
    );
  }

  next(): Promise<HttpSendOutcome> {
    return this.outcome.promise;
  }

  ask(ask: Extract<HttpSendOutcome, { kind: 'ask' }>['ask']): Promise<boolean> {
    const { signal } = this.controller;
    if (signal.aborted) return Promise.reject(signal.reason as Error);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle(false), ANSWER_TIMEOUT_MS);
      const onAbort = (): void => {
        clearTimeout(timer);
        this.answered = undefined;
        this.outcome = Promise.withResolvers();
        reject(signal.reason as Error);
      };
      const settle = (isAllowed: boolean): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        this.answered = undefined;
        this.outcome = Promise.withResolvers();
        resolve(isAllowed);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.answered = settle;
      this.outcome.resolve({ kind: 'ask', ask });
    });
  }

  answer(isAllowed: boolean): Promise<HttpSendOutcome> {
    this.answered?.(isAllowed);
    return this.next();
  }

  cancel(): void {
    this.controller.abort(new Error('The request was cancelled.'));
  }
}

export interface EngineDeps {
  post(answer: EngineAnswer): void;
  secureContext(): SecureContext;
  log: Logger;
}

/** What the worker does with each command, apart from the process it runs in. */
export function createHttpEngine({ post, secureContext, log }: EngineDeps) {
  const queue = new RequestQueue();
  const sends = new Map<string, ActiveSend>();
  let bodies: BodyStore | undefined;

  const store = (): BodyStore => {
    if (!bodies) throw new Error('The engine has not started.');
    return bodies;
  };

  function start(sendId: string, request: EngineRequest): Promise<HttpSendOutcome> {
    if (sends.has(sendId)) throw new Error('This request is already being sent.');
    const deps = { bodies: store(), queue, secureContext };
    const send: ActiveSend = new ActiveSend(
      (self, signal) => sendRequest(request, deps, { signal, ask: question => self.ask(question) }),
      () => {
        if (sends.get(sendId) === send) sends.delete(sendId);
      }
    );
    sends.set(sendId, send);
    return send.next();
  }

  async function run(call: EngineCall): Promise<EngineCalls[keyof EngineCalls]['result']> {
    switch (call.method) {
      case 'send':
        return start(call.params.sendId, call.params.request);
      case 'answer': {
        const { sendId, isAllowed } = call.params;
        const send = sends.get(sendId);
        if (!send) throw new Error('This request has ended.');
        return send.answer(isAllowed);
      }
      case 'read':
        return store().readText(call.params.replyId, call.params.start, call.params.length);
      case 'read-bytes':
        return store().readBytes(call.params.replyId, call.params.maxBytes);
      case 'copy':
        return store().copyTo(call.params.replyId, call.params.destination);
      default:
        return call satisfies never;
    }
  }

  return async function handle(command: EngineCommand): Promise<void> {
    switch (command.type) {
      case 'start':
        bodies = new BodyStore(command.bodyFolder);
        return;
      case 'cancel':
        sends.get(command.sendId)?.cancel();
        sends.delete(command.sendId);
        return;
      case 'discard':
        await bestEffort(store().discard(command.replyIds), 'remove replies', log);
        return;
      case 'call':
        try {
          post({ id: command.id, ok: true, result: await run(command) });
        } catch (err) {
          post({ id: command.id, ok: false, message: errorMessage(err) });
        }
        return;
      default:
        command satisfies never;
    }
  };
}
