import { errorCode, errorMessage } from '@shared/utils/errors';
import type { HttpRoute } from '@ext/http/shared/route';
import { ExplainedError } from './connectionErrors';
import { dialledHost } from './proxy';
import type { TunnelAnswer, TunnelRequest } from './protocol';

/** The way to one server through a saved host or cluster, for one request. */
export interface Tunnel {
  /** Connect here, and nowhere else. */
  readonly socketPath: string;
  /** The saved host or cluster. */
  readonly name: string;
  /** Gives the tunnel back, and resolves to what to show when the tunnel is what failed. Rejects when `signal` aborts. */
  explain(failure: unknown, signal: AbortSignal): Promise<string | undefined>;
  /** Gives the tunnel back, once. */
  hangUp(): void;
}

export interface TunnelClient {
  /** Asks main for a tunnel to the server of `url`. Rejects at once when `signal` aborts, and never leaves one behind. */
  open(route: HttpRoute, url: URL, signal: AbortSignal): Promise<Tunnel>;
  /** An answer of main. One that nobody waits for any more is dropped. */
  onAnswer(answer: TunnelAnswer): void;
}

const portOf = (url: URL): number => Number(url.port || (url.protocol === 'https:' ? 443 : 80));

/** The worker's side of a route: main holds the tunnel, and gives out the socket it listens on. */
export function createTunnelClient(post: (request: TunnelRequest) => void): TunnelClient {
  const waiting = new Map<number, (answer: TunnelAnswer) => void>();
  let nextId = 0;

  function ask(request: TunnelRequest, signal: AbortSignal): Promise<TunnelAnswer> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const { dialId } = request;
      const stop = (): void => {
        waiting.delete(dialId);
        reject(signal.reason as Error);
      };
      signal.addEventListener('abort', stop, { once: true });
      waiting.set(dialId, answer => {
        signal.removeEventListener('abort', stop);
        waiting.delete(dialId);
        resolve(answer);
      });
      post(request);
    });
  }

  return {
    async open(route, url, signal) {
      const dialId = nextId++;
      let isHeld = true;
      const hangUp = (): void => {
        if (!isHeld) return;
        isHeld = false;
        post({ type: 'hang-up', dialId });
      };
      try {
        const target = { host: dialledHost(url), port: portOf(url) };
        const { tunnel, problem } = await ask({ type: 'dial', dialId, route, target }, signal);
        // Without a path, Node would connect to the host itself.
        if (!tunnel?.socketPath) throw new ExplainedError(problem ?? 'The route is not open.');
        return {
          ...tunnel,
          hangUp,
          async explain(failure, whileSending) {
            if (!isHeld) return undefined;
            whileSending.throwIfAborted();
            isHeld = false;
            const lost = { message: errorMessage(failure), code: errorCode(failure) };
            const answer = await ask({ type: 'hang-up', dialId, failure: lost }, whileSending);
            return answer.problem;
          }
        };
      } catch (err) {
        hangUp();
        throw err;
      }
    },
    onAnswer: answer => waiting.get(answer.dialId)?.(answer)
  };
}
