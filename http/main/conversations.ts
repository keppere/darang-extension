import type { HttpAsk } from '../shared/send.types';

/** A question nobody answers is taken as a no. */
const ANSWER_TIMEOUT_MS = 10 * 60_000;

export interface Question {
  kind: 'ask';
  ask: HttpAsk;
}

export interface Answer {
  isAllowed: boolean;
  /** To add the origin to the environment's allowed ones. */
  shouldRemember?: boolean;
}

/** What running work can do with the user who waits for it. */
export interface Turn {
  signal: AbortSignal;
  ask(ask: HttpAsk): Promise<Answer>;
}

/** Work that stops at questions. Whoever waits for it gets each question, then the end. */
class Conversation<T> {
  private readonly controller = new AbortController();
  private outcome = Promise.withResolvers<T | Question>();
  private settleQuestion?: (answer: Answer) => void;

  constructor(run: (turn: Turn) => Promise<T>, onEnd: () => void) {
    const { signal } = this.controller;
    this.keepQuiet();
    run({ signal, ask: question => this.ask(question) }).then(
      outcome => {
        onEnd();
        this.outcome.resolve(outcome);
      },
      (err: unknown) => {
        onEnd();
        this.outcome.reject(err as Error);
      }
    );
  }

  get next(): Promise<T | Question> {
    return this.outcome.promise;
  }

  /** `undefined` when it waits for no answer. */
  answer(answer: Answer): Promise<T | Question> | undefined {
    if (!this.settleQuestion) return undefined;
    this.settleQuestion(answer);
    return this.next;
  }

  cancel(): void {
    this.controller.abort(new Error('The request was cancelled.'));
  }

  private ask(ask: HttpAsk): Promise<Answer> {
    const { signal } = this.controller;
    if (signal.aborted) return Promise.reject(signal.reason as Error);
    return new Promise((resolve, reject) => {
      const close = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        this.settleQuestion = undefined;
        this.outcome = Promise.withResolvers();
        this.keepQuiet();
      };
      const settle = (answer: Answer): void => {
        close();
        resolve(answer);
      };
      const onAbort = (): void => {
        close();
        reject(signal.reason as Error);
      };
      const timer = setTimeout(() => settle({ isAllowed: false }), ANSWER_TIMEOUT_MS);
      signal.addEventListener('abort', onAbort, { once: true });
      this.settleQuestion = settle;
      this.outcome.resolve({ kind: 'ask', ask });
    });
  }

  /** After a cancel or a timeout, nobody may be waiting for the end. */
  private keepQuiet(): void {
    this.outcome.promise.catch(() => undefined);
  }
}

/** Running work by the id its caller gave it. */
export class Conversations<T> {
  private readonly running = new Map<string, Conversation<T>>();

  start(id: string, run: (turn: Turn) => Promise<T>): Promise<T | Question> {
    if (this.running.has(id)) throw new Error('This request is already being sent.');
    const conversation: Conversation<T> = new Conversation(run, () => {
      if (this.running.get(id) === conversation) this.running.delete(id);
    });
    this.running.set(id, conversation);
    return conversation.next;
  }

  answer(id: string, answer: Answer): Promise<T | Question> {
    const next = this.running.get(id)?.answer(answer);
    if (!next) throw new Error('This request has ended.');
    return next;
  }

  cancel(id: string): void {
    this.running.get(id)?.cancel();
    this.running.delete(id);
  }

  cancelAll(): void {
    for (const id of [...this.running.keys()]) this.cancel(id);
  }
}
