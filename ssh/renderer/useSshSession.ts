import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  SshChannelKind,
  SshPortMessage,
  SshPrompt,
  SshPromptAnswer,
  SshSessionStatus
} from '@ext/ssh/shared/types';
import { readTabPayload, updateTabPayload } from '@host/renderer/tabs';
import { SSH_TAB_KIND, type SshTab } from './sshTabs';
import { useSshStore } from './ssh.store';
import { claimSessionPort, sshApi } from './ssh.api';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('ssh-session');

/** A session as a tab sees it — `starting` until the first status arrives. */
export type SessionViewStatus = SshSessionStatus | { state: 'starting' };

export type EndedStatus = Extract<SshSessionStatus, { state: 'closed' | 'error' }>;

export const isSessionEnded = (s: SessionViewStatus): s is EndedStatus =>
  s.state === 'closed' || s.state === 'error';

/** Why a tab is showing an ended session. */
export type EndedBy =
  /** The session it had closed or failed. */
  | 'session'
  /** Opening a new session failed before one existed. */
  | 'start'
  /** It had a session before a restart or reload, and that one is gone. */
  | 'reattach';

/** The session a tab of `kind` holds right now. */
function tabSessionId(tabId: string, kind: SshChannelKind): string | undefined {
  return readTabPayload(tabId, SSH_TAB_KIND[kind])?.sessionId;
}

/** Keep the tab's live session on it (saved), or clear it once the session ended. */
function setTabSessionId(tabId: string, kind: SshChannelKind, sessionId: string | undefined): void {
  updateTabPayload(tabId, SSH_TAB_KIND[kind], payload => ({ ...payload, sessionId }));
}

interface Options {
  tab: SshTab;
  kind: SshChannelKind;
  /** What a session of this kind is opened with (a terminal's size, a Monitor's interval). */
  openWith?: () => { cols?: number; rows?: number; intervalSec?: number; cwd?: string };
  /** A port was bound (new session or reattach): send what the worker needs first. */
  onBound?: (port: MessagePort) => void;
  /** Every message besides status and prompts, which the hook handles. */
  onMessage?: (message: SshPortMessage, port: MessagePort) => void;
  /** The tab is now showing an ended session. */
  onEnded?: (status: EndedStatus, by: EndedBy) => void;
}

/**
 * The part of an SSH tab that is the same for every kind: open a session on
 * the tab's host, or reattach to the one it had (a remount, a window reload),
 * track its status for the tab and the sidebar, surface its prompts, and let
 * go of the port — never the session — on unmount. Closing the tab is what
 * ends a session (the tab kinds' `onClosed`).
 *
 * The tab calls `start()` once it is ready (a terminal, once xterm has a size).
 */
export function useSshSession({ tab, kind, ...handlers }: Options) {
  const handlersRef = useRef(handlers);
  // Callbacks run from the port and from async work, so they read the latest handlers through the
  // ref; it is brought up to date as soon as a render commits, before any effect of the tab runs.
  useLayoutEffect(() => {
    handlersRef.current = handlers;
  });
  const portRef = useRef<MessagePort | null>(null);
  const statusRef = useRef<SessionViewStatus>({ state: 'starting' });
  /**
   * Bumped on every mount and unmount, and whenever a new session attempt
   * replaces the last: async work checks it to know it has been superseded.
   */
  const generation = useRef(0);
  /** A connect is in flight — asking again must not start a second session. */
  const connecting = useRef(false);
  const [status, setStatusState] = useState<SessionViewStatus>({ state: 'starting' });
  const [prompts, setPrompts] = useState<Array<{ promptId: string; prompt: SshPrompt }>>([]);

  const hostId = tab.sshHostId;
  const tabId = tab.id;

  const setStatus = useCallback(
    (next: SessionViewStatus, sessionId?: string) => {
      statusRef.current = next;
      setStatusState(next);
      if (sessionId && hostId && next.state !== 'starting') {
        useSshStore.getState().setSessionStatus(sessionId, hostId, next);
      }
    },
    [hostId]
  );

  const end = useCallback(
    (ended: EndedStatus, by: EndedBy, sessionId?: string) => {
      setStatus(ended, sessionId);
      setPrompts([]);
      setTabSessionId(tabId, kind, undefined);
      handlersRef.current.onEnded?.(ended, by);
    },
    [kind, setStatus, tabId]
  );

  const post = useCallback((message: SshPortMessage) => {
    portRef.current?.postMessage(message);
  }, []);

  const bindPort = useCallback(
    async (sessionId: string) => {
      const mine = generation.current;
      const port = await claimSessionPort(sessionId);
      if (generation.current !== mine) {
        port.close();
        return;
      }
      portRef.current?.close();
      portRef.current = port;
      handlersRef.current.onBound?.(port);
      port.onmessage = event => {
        const msg = event.data as SshPortMessage;
        switch (msg.t) {
          case 'status':
            if (isSessionEnded(msg.status)) end(msg.status, 'session', sessionId);
            else setStatus(msg.status, sessionId);
            return;
          case 'prompt':
            setPrompts(p => [...p, { promptId: msg.promptId, prompt: msg.prompt }]);
            return;
          default:
            handlersRef.current.onMessage?.(msg, port);
        }
      };
    },
    [end, setStatus]
  );

  /** Open a new session on the host. */
  const connect = useCallback(async () => {
    if (!hostId || connecting.current) return;
    const mine = ++generation.current;
    connecting.current = true;
    setStatus({ state: 'connecting' });
    try {
      const options = handlersRef.current.openWith?.();
      const { sessionId } = await sshApi.openSession({ hostId, kind, ...options });
      if (generation.current !== mine) {
        // Unmounted while the session was opening (the tab closed, or React
        // remounted it): nothing will ever show this session, so end it.
        void bestEffort(
          useSshStore.getState().closeSession(sessionId),
          'close overtaken session',
          log
        );
        return;
      }
      setTabSessionId(tabId, kind, sessionId);
      await bindPort(sessionId);
    } catch (err) {
      if (generation.current !== mine) return;
      end(
        { state: 'error', message: errorMessage(err) || 'Could not start the session.' },
        'start'
      );
    } finally {
      // A restart may already have started a newer connect; that one owns the flag now.
      if (generation.current === mine) connecting.current = false;
    }
  }, [bindPort, end, hostId, kind, setStatus, tabId]);

  /** Reattach to the tab's live session, or open one. Call once the tab is ready. */
  const start = useCallback(async () => {
    const existing = tabSessionId(tabId, kind);
    if (!existing) return connect();
    const mine = generation.current;
    setStatus({ state: 'connecting' });
    const alive = await sshApi.attach(existing).catch(() => false);
    if (generation.current !== mine) return;
    if (alive) {
      await bindPort(existing).catch(err => {
        if (generation.current === mine) {
          setStatus({ state: 'error', message: errorMessage(err) });
        }
      });
      return;
    }
    end({ state: 'closed', reason: 'Disconnected.' }, 'reattach');
  }, [bindPort, connect, end, kind, setStatus, tabId]);

  /** End this tab's session and open a fresh one on the same host. */
  const restart = useCallback(() => {
    const sessionId = tabSessionId(tabId, kind);
    // Whatever was still attaching belongs to the session being thrown away.
    generation.current++;
    connecting.current = false;
    setPrompts([]);
    portRef.current?.close();
    portRef.current = null;
    if (sessionId) {
      setTabSessionId(tabId, kind, undefined);
      void bestEffort(
        useSshStore.getState().closeSession(sessionId),
        'close session before reconnect',
        log
      );
    }
    void connect();
  }, [connect, kind, tabId]);

  const answer = useCallback(
    (promptId: string, reply: SshPromptAnswer) => {
      post({ t: 'prompt-answer', promptId, answer: reply });
      setPrompts(p => p.filter(x => x.promptId !== promptId));
    },
    [post]
  );

  // One mount, one generation; unmounting lets go of the view only — the
  // session keeps running for the next mount.
  useEffect(() => {
    // Not a DOM ref: bumping the counter is the point, so the cleanup must see the live one.
    const mount = generation;
    mount.current++;
    return () => {
      // Work still in flight for this mount sees a different value and knows its tab is gone.
      mount.current++;
      // A connect still in flight belongs to this mount, which is gone: it will
      // close its own session. The next mount must be free to start its own —
      // React mounts twice in development (StrictMode), and a flag left set
      // here kept every tab on "Connecting…" for good.
      connecting.current = false;
      portRef.current?.postMessage({ t: 'detach' });
      portRef.current?.close();
      portRef.current = null;
    };
  }, [tabId]);

  return { status, statusRef, prompts, answer, post, start, connect, restart };
}
