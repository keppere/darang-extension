// ──────────────────────────────────────────────
// Claiming a dialect stream's MessagePort in the window (R7 #483, R8 #484). Main posts each stream's port on the pack's
// port event under the window's own `requestId`; it can land before or after `invoke` settles, so a claim either takes a
// port that already arrived or waits for it. An unclaimed port (its tab closed first) is closed after a while.
// ──────────────────────────────────────────────

import type { IpcEvent } from '@shared/types/ipc.events';
import { onExtensionPort } from '@host/renderer/ipc';

const UNCLAIMED_PORT_TTL_MS = 30_000;
const CLAIM_TIMEOUT_MS = 15_000;

export interface ClaimedPort {
  readonly port: MessagePort;
  readonly streamId: string;
}

export type ClaimPort = (
  requestId: string,
  signal?: AbortSignal,
  timeoutMs?: number
) => Promise<ClaimedPort>;

/** A claim function for one port event; `label` names the stream in its errors ("Pub/Sub", "stream tail"). */
export function createPortClaimer(
  event: IpcEvent,
  isHandoff: (payload: unknown) => payload is { requestId: string; streamId: string },
  label: string
): ClaimPort {
  const arrived = new Map<string, ClaimedPort>();
  const waiting = new Map<string, (entry: ClaimedPort) => void>();

  const deliver = (requestId: string, streamId: string, port: MessagePort): void => {
    const claim = waiting.get(requestId);
    if (claim) {
      waiting.delete(requestId);
      claim({ port, streamId });
      return;
    }
    arrived.get(requestId)?.port.close();
    const entry: ClaimedPort = { port, streamId };
    arrived.set(requestId, entry);
    // Nobody claimed it (the tab unmounted before invoke settled): close it rather than leak it.
    setTimeout(() => {
      if (arrived.get(requestId) === entry) {
        arrived.delete(requestId);
        port.close();
      }
    }, UNCLAIMED_PORT_TTL_MS);
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    onExtensionPort(event, (payload, ports) => {
      const port = ports[0];
      if (!port || !isHandoff(payload)) return;
      deliver(payload.requestId, payload.streamId, port);
    });
  }

  const aborted = () => new Error(`${label} port claim aborted.`);

  return (requestId, signal, timeoutMs = CLAIM_TIMEOUT_MS) => {
    const ready = arrived.get(requestId);
    if (ready) {
      arrived.delete(requestId);
      if (signal?.aborted) {
        ready.port.close();
        return Promise.reject(aborted());
      }
      return Promise.resolve(ready);
    }
    if (signal?.aborted) return Promise.reject(aborted());
    return new Promise<ClaimedPort>((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer);
        if (waiting.get(requestId) === onArrive) waiting.delete(requestId);
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = (): void => {
        cleanup();
        reject(aborted());
      };
      const onArrive = (entry: ClaimedPort): void => {
        cleanup();
        resolve(entry);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for the ${label} stream port.`));
      }, timeoutMs);
      waiting.set(requestId, onArrive);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  };
}
