import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';

/**
 * The "window" that owns a stream main reads itself (the assistant's one-shot logs, exec and kubectl). It is not a
 * webContents id (those start at 1), so `webContents.fromId` finds nothing and no window is ever told.
 */
export const IN_PROCESS_OWNER = -1;

const listeners = new Map<string, (event: KubeStreamEvent) => void>();

/**
 * Take the events of a local kubectl run started under {@link IN_PROCESS_OWNER}. A run's events are asynchronous, so
 * registering right after `start` returns its id misses nothing. Returns the function that stops listening.
 */
export function listenInProcess(streamId: string, listener: (event: KubeStreamEvent) => void) {
  listeners.set(streamId, listener);
  return () => void listeners.delete(streamId);
}

/** Hand an event of an in-process stream to its listener; an `end` also drops the listener. */
export function deliverInProcess(event: KubeStreamEvent): void {
  listeners.get(event.streamId)?.(event);
  if (event.kind === 'end') listeners.delete(event.streamId);
}
