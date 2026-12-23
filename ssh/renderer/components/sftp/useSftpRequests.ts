import { useCallback, useEffect, useRef } from 'react';
import type { SftpRequest, SftpResults, SshPortMessage } from '@ext/ssh/shared/types';

type Pending = { resolve: (value: unknown) => void; reject: (err: Error) => void };

/**
 * Request/response over an SFTP session's port. `request` rejects at once when
 * there is no port, and every request still waiting is rejected when the port
 * goes (a reconnect, a remount) — nothing waits forever for an answer that
 * can't come.
 */
export function useSftpRequests(post: (message: SshPortMessage) => void, bound: boolean) {
  const pending = useRef(new Map<string, Pending>());
  const next = useRef(0);

  const failAll = useCallback((why: string) => {
    for (const p of pending.current.values()) p.reject(new Error(why));
    pending.current.clear();
  }, []);

  useEffect(() => {
    if (!bound) failAll('Not connected.');
  }, [bound, failAll]);
  useEffect(() => () => failAll('Closed.'), [failAll]);

  const request = useCallback(
    <R extends SftpRequest>(req: R): Promise<SftpResults[R['op']]> => {
      if (!bound) return Promise.reject(new Error('Not connected.'));
      const id = `q${++next.current}`;
      return new Promise((resolve, reject) => {
        pending.current.set(id, { resolve: resolve as (v: unknown) => void, reject });
        post({ t: 'sftp-req', id, req });
      });
    },
    [bound, post]
  );

  /** Feed port messages here; returns true for the ones it consumed. */
  const onMessage = useCallback((msg: SshPortMessage): boolean => {
    if (msg.t !== 'sftp-res') return false;
    const p = pending.current.get(msg.id);
    pending.current.delete(msg.id);
    if (msg.ok) p?.resolve(msg.result);
    else p?.reject(new Error(msg.error));
    return true;
  }, []);

  return { request, onMessage };
}
