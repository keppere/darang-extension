import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import type { Logger } from '@shared/utils/logger';
import { CookieJar } from '@ext/http/shared/cookieJar';
import type { HttpSendOutcome } from '@ext/http/shared/send.types';
import { BodyStore } from './bodyStore';
import type {
  EngineCall,
  EngineCalls,
  EngineCommand,
  EngineMessage,
  EngineRequest
} from './protocol';
import { RequestQueue } from './requestQueue';
import type { Trust } from './secureContext';
import { sendRequest } from './sendRequest';
import { createTunnelClient } from './tunnels';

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
  post(message: EngineMessage): void;
  trust: Trust;
  log: Logger;
}

/** What the worker does with each command, apart from the process it runs in. */
export function createHttpEngine({ post, trust, log }: EngineDeps) {
  const queue = new RequestQueue();
  const tunnels = createTunnelClient(post);
  const sends = new Map<string, ActiveSend>();
  let bodies: BodyStore | undefined;

  /** In memory only: cookies are gone when the app closes. */
  const jars = new Map<string, CookieJar>();
  const jarOf = (id: string): CookieJar => {
    const jar = jars.get(id) ?? new CookieJar();
    jars.set(id, jar);
    return jar;
  };

  const store = (): BodyStore => {
    if (!bodies) throw new Error('The engine has not started.');
    return bodies;
  };

  function start(sendId: string, request: EngineRequest): Promise<HttpSendOutcome> {
    if (sends.has(sendId)) throw new Error('This request is already being sent.');
    const deps = { bodies: store(), queue, trust, tunnels, jarOf };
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
      case 'cookies':
        return jars.get(call.params.jarId)?.list(Date.now()) ?? [];
      case 'cookie-value':
        return jars.get(call.params.jarId)?.reveal(call.params.cookieId);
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
      case 'tunnel':
        tunnels.onAnswer(command);
        return;
      case 'forget-cookies':
        if (command.cookieId === undefined) jars.get(command.jarId)?.clear();
        else jars.get(command.jarId)?.remove(command.cookieId);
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
