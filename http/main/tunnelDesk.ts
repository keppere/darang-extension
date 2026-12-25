import type { LeaseTunnel, TunnelLease } from '@host/main/dbTunnels';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import type { Logger } from '@shared/utils/logger';
import { routeItemId } from '../shared/route';
import type { TunnelAnswer, TunnelRequest } from './engine/protocol';

export interface TunnelDeskDeps {
  lease: LeaseTunnel;
  /** The name of a saved host or cluster, or `undefined` when it is not saved here. */
  nameOf(id: string): Promise<string | undefined>;
  log: Pick<Logger, 'debug'>;
}

/** The tunnels one worker process has borrowed. */
export interface TunnelDesk {
  onRequest(request: TunnelRequest): void;
  /** Gives everything back, also what is still being opened. */
  closeAll(): void;
}

interface Dial {
  name: string;
  lease?: TunnelLease;
}

/** Hosts and clusters were made to carry database connections, and their packages say so. */
function forRequest(text: string): string {
  const reworded = text
    .replace(/^(?:SSH|Kubernetes) tunnel:\s*/i, '')
    .replace(/\bdatabase connection\b/g, 'request');
  return reworded.charAt(0).toUpperCase() + reworded.slice(1);
}

function lossText(name: string, reason: string): string {
  // Such a text says what became of a connection to a database, which is no help here.
  return /\bdatabase\b/i.test(reason)
    ? `The connection through "${name}" was lost before the request ended. Send it again once "${name}" can be reached.`
    : `The request through "${name}" failed. ${forRequest(reason)}`;
}

/**
 * Borrows a tunnel of the host for each request the worker dials, and gives it back when the worker hangs up, however
 * the request ended. A tunnel that opens after that goes straight back. The worker only learns the socket and a name.
 */
export function createTunnelDesk(
  { lease, nameOf, log }: TunnelDeskDeps,
  post: (answer: TunnelAnswer) => void
): TunnelDesk {
  const dials = new Map<number, Dial>();
  let isClosed = false;
  /** What the host makes of the error, if it was the tunnel that broke. */
  const release = (held: TunnelLease | undefined, error?: Error): Promise<Error | undefined> =>
    bestEffort(async () => held?.release(error), 'give a tunnel back', log);

  async function dial({
    dialId,
    route,
    target
  }: Extract<TunnelRequest, { type: 'dial' }>): Promise<void> {
    const opening: Dial = { name: '' };
    dials.set(dialId, opening);
    const isWanted = (): boolean => dials.get(dialId) === opening;
    const refuse = (problem: string): void => {
      if (!isWanted()) return;
      dials.delete(dialId);
      post({ dialId, problem });
    };
    try {
      const name = await nameOf(routeItemId(route));
      if (name === undefined) {
        const what = route.sshTunnel ? 'SSH host' : 'cluster';
        refuse(
          `Nothing was sent: the ${what} this environment goes through is not saved on this device.`
        );
        return;
      }
      opening.name = name;
      if (!isWanted()) return;
      const opened = await lease(route, target);
      if (!isWanted()) {
        void release(opened);
        return;
      }
      opening.lease = opened;
      post({ dialId, tunnel: { socketPath: opened.socketPath, name } });
    } catch (err) {
      const through = opening.name ? `"${opening.name}"` : 'its saved host or cluster';
      log.debug('a route could not be opened', { itemId: routeItemId(route) });
      refuse(
        `Nothing was sent: the way through ${through} could not be opened. ${forRequest(errorMessage(err))}`
      );
    }
  }

  async function hangUp({
    dialId,
    failure
  }: Extract<TunnelRequest, { type: 'hang-up' }>): Promise<void> {
    const ended = dials.get(dialId);
    dials.delete(dialId);
    if (!failure) {
      void release(ended?.lease);
      return;
    }
    const error = Object.assign(new Error(failure.message), { code: failure.code });
    const explained = await release(ended?.lease, error);
    if (isClosed) return;
    const isTunnels = ended !== undefined && explained !== undefined && explained !== error;
    post({ dialId, problem: isTunnels ? lossText(ended.name, explained.message) : undefined });
  }

  return {
    onRequest(request) {
      // A process can end with messages still on their way.
      if (isClosed) return;
      switch (request.type) {
        case 'dial':
          void dial(request);
          return;
        case 'hang-up':
          void hangUp(request);
          return;
        default:
          request satisfies never;
      }
    },
    closeAll() {
      isClosed = true;
      for (const { lease: held } of dials.values()) void release(held);
      dials.clear();
    }
  };
}
