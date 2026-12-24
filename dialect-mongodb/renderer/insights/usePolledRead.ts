// ──────────────────────────────────────────────
// usePolledRead.ts: reads something from the server, again and again while somebody looks at it.
//
// The next read is only planned once the last one has answered, so a slow server never has two of them. Nothing is asked
// while the tab is in the background, the window is hidden or the connection is closed; what runs then is stopped.
// ──────────────────────────────────────────────

import { useCallback, useEffect, useState } from 'react';
import { useHostConnectionStatuses } from '@host/renderer/query';
import { errorMessage } from '@shared/utils/errors';
import { useIsWindowVisible } from '../topology/useTopology';

export interface PolledRead<V> {
  /** The last answer, also while it is read again and after a read that failed. */
  readonly value?: V;
  readonly readAtMs?: number;
  readonly error?: string;
  readonly isConnected: boolean;
  readonly isLoading: boolean;
  readonly reload: () => void;
}

export interface PolledReadOptions<T, V> {
  readonly connectionId: string;
  readonly isActive: boolean;
  /** Seconds from an answer to the next read; 0 for reads on request only. */
  readonly refreshSecs: number;
  /** Must keep its identity: a new one is a new question, which is asked at once. */
  readonly read: (signal: AbortSignal) => Promise<T>;
  readonly merge: (previous: V | undefined, answer: T) => V;
  /** False once asking again is of no use: the server refused, and would refuse every time. */
  readonly isWorthPolling: (value: V) => boolean;
}

type Read<T> = (signal: AbortSignal) => Promise<T>;

interface Answer<T, V> {
  readonly read: Read<T>;
  readonly request: number;
  readonly endedAtMs: number;
  readonly value?: V;
  readonly readAtMs?: number;
  readonly error?: string;
}

export const keepLatest = <T>(_previous: T | undefined, answer: T): T => answer;

export function usePolledRead<T, V>({
  connectionId,
  isActive,
  refreshSecs,
  read,
  merge,
  isWorthPolling
}: PolledReadOptions<T, V>): PolledRead<V> {
  const isConnected = useHostConnectionStatuses()[connectionId] === 'connected';
  const isVisible = useIsWindowVisible();
  const canRead = isConnected && isActive && isVisible;
  const [request, setRequest] = useState(0);
  const [answer, setAnswer] = useState<Answer<T, V>>();
  const isAnswered = answer?.request === request && answer.read === read;
  const isLoading = canRead && !isAnswered;

  useEffect(() => {
    if (!isLoading) return;
    const controller = new AbortController();
    const { signal } = controller;
    read(signal).then(
      result => {
        if (signal.aborted) return;
        const now = Date.now();
        setAnswer(previous => ({
          read,
          request,
          endedAtMs: now,
          readAtMs: now,
          value: merge(previous?.value, result)
        }));
      },
      (err: unknown) => {
        if (signal.aborted) return;
        // The answer to another question is no older answer to this one.
        setAnswer(previous => ({
          ...(previous?.read === read && previous),
          read,
          request,
          endedAtMs: Date.now(),
          error: errorMessage(err)
        }));
      }
    );
    return () => controller.abort();
  }, [isLoading, read, request, merge]);

  const reload = useCallback(() => setRequest(previous => previous + 1), []);

  const endedAtMs = answer?.endedAtMs;
  const isUseful = answer?.value === undefined || isWorthPolling(answer.value);
  const isWaiting = canRead && isAnswered && isUseful && refreshSecs > 0;
  useEffect(() => {
    if (!isWaiting || endedAtMs === undefined) return;
    // Counted from the last read: a tab that comes back after a while is read at once.
    const waitMs = Math.max(0, endedAtMs + refreshSecs * 1000 - Date.now());
    const timer = setTimeout(reload, waitMs);
    return () => clearTimeout(timer);
  }, [isWaiting, refreshSecs, endedAtMs, reload]);

  return {
    value: answer?.value,
    readAtMs: answer?.readAtMs,
    error: answer?.error,
    isConnected,
    isLoading,
    reload
  };
}
