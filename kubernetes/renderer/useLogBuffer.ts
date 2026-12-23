import { useCallback, useEffect, useRef, useState } from 'react';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';

/** What is kept of a log: the last lines, so a chatty pod cannot take the window's memory. */
export const MAX_LOG_LINES = 20_000;
const FLUSH_MS = 100;

export type LogStatus = 'idle' | 'streaming' | 'ended' | 'error';

/**
 * The lines of a log stream, kept in memory (the last {@link MAX_LOG_LINES}), with the stream's state. The view
 * redraws at most every 100 ms however fast lines arrive. `onEvent` goes to `useKubeStream`.
 */
export function useLogBuffer() {
  const lines = useRef<string[]>([]);
  const partial = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<LogStatus>('idle');
  const [message, setMessage] = useState('');

  const flush = useCallback(() => {
    timer.current = undefined;
    setVersion(v => v + 1);
  }, []);
  const schedule = useCallback(() => {
    timer.current ??= setTimeout(flush, FLUSH_MS);
  }, [flush]);

  const onEvent = useCallback(
    (event: KubeStreamEvent) => {
      if (event.kind === 'data') {
        const parts = (partial.current + event.data).split('\n');
        partial.current = parts.pop() ?? '';
        // A loop, not a spread: one chunk of a big log can hold more lines than a call can take as arguments.
        for (const part of parts) lines.current.push(part.replace(/\r$/, ''));
        if (lines.current.length > MAX_LOG_LINES) {
          lines.current.splice(0, lines.current.length - MAX_LOG_LINES);
        }
        schedule();
        return;
      }
      if (partial.current) {
        lines.current.push(partial.current);
        partial.current = '';
      }
      setStatus(event.reason ? 'error' : 'ended');
      setMessage(event.reason ?? '');
      schedule();
    },
    [schedule]
  );

  /** Forget the lines and say a stream is starting. */
  const reset = useCallback(() => {
    lines.current = [];
    partial.current = '';
    setStatus('streaming');
    setMessage('');
    setVersion(v => v + 1);
  }, []);

  const clear = useCallback(() => {
    lines.current = [];
    partial.current = '';
    setVersion(v => v + 1);
  }, []);

  const fail = useCallback((text: string) => {
    setStatus('error');
    setMessage(text);
  }, []);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = undefined;
    },
    []
  );

  /** Every kept line, with a line still being written last. */
  const all = useCallback(
    () => (partial.current ? [...lines.current, partial.current] : lines.current),
    []
  );

  return { onEvent, reset, clear, fail, all, version, status, message };
}
