// ──────────────────────────────────────────────
// ssh.store.ts — saved SSH hosts and live terminal sessions
//
// Deliberately apart from connections.store: SSH hosts share the local
// `connections` table, but nothing here has databases, a schema or an
// "active database", and nothing that expects a DialectId may see one.
// ──────────────────────────────────────────────

import { create } from 'zustand';
import type { SshHostConfig, SshSessionStatus } from '@ext/ssh/shared/types';
import { sshApi } from './ssh.api';
import { extensionIpcAvailable } from '@host/renderer/ipc';
import { forgetConnection } from '@host/renderer/recentConnections';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('ssh');

export interface SshSessionInfo {
  hostId: string;
  status: SshSessionStatus;
}

interface SshStore {
  hosts: SshHostConfig[];
  loaded: boolean;
  /** Live sessions by id — kept current by the tabs' ports and by main's status events. */
  sessions: Record<string, SshSessionInfo>;
  /**
   * Hosts whose latest login failed, with the reason: a failed session is dropped from `sessions`, so this is
   * the only trace that the host is in error rather than simply not connected. A host that connects again is
   * cleared.
   */
  failedHosts: Record<string, string>;
  /** SFTP tabs' queued and running transfers, by tab id — closing one would cancel them. */
  activeTransfers: Record<string, number>;
  setActiveTransfers: (tabId: string, count: number) => void;

  load: () => Promise<void>;
  add: (config: SshHostConfig) => Promise<SshHostConfig>;
  update: (config: SshHostConfig) => Promise<SshHostConfig>;
  remove: (id: string) => Promise<void>;
  setSessionStatus: (sessionId: string, hostId: string, status: SshSessionStatus) => void;
  /** End a session. Main reports nothing for one that was closed on request, so it is forgotten here. */
  closeSession: (sessionId: string) => Promise<void>;
}

/** Connecting, logging in or connected — anything a close would cut off. */
export function isLiveStatus(status: SshSessionStatus | undefined): boolean {
  return (
    status?.state === 'connecting' ||
    status?.state === 'authenticating' ||
    status?.state === 'ready'
  );
}

/**
 * A host's connection state, from its live sessions: connected once any is
 * ready, connecting while any is still logging in. (Sessions that closed or
 * failed are dropped from `sessions`, so there is no lasting error state.)
 */
export function hostStatus(
  sessions: Record<string, SshSessionInfo>,
  hostId: string
): 'connected' | 'connecting' | 'disconnected' {
  let connecting = false;
  for (const s of Object.values(sessions)) {
    if (s.hostId !== hostId || !isLiveStatus(s.status)) continue;
    if (s.status.state === 'ready') return 'connected';
    connecting = true;
  }
  return connecting ? 'connecting' : 'disconnected';
}

/**
 * What a host's server says it runs (`OpenSSH_9.6p1`), from a ready session: the tab's own when it has
 * one, otherwise any other session on the same host (they share one login).
 */
export function hostServerVersion(
  sessions: Record<string, SshSessionInfo>,
  hostId: string,
  sessionId?: string
): string | undefined {
  const own = sessionId ? sessions[sessionId] : undefined;
  const versionOf = (s: SshSessionInfo | undefined) =>
    s?.status.state === 'ready' ? s.status.serverVersion : undefined;
  const ownVersion = own?.hostId === hostId ? versionOf(own) : undefined;
  if (ownVersion) return ownVersion;
  for (const s of Object.values(sessions)) {
    if (s.hostId === hostId && versionOf(s)) return versionOf(s);
  }
  return undefined;
}

/** Hosts with at least one live session, in the order the hosts are listed. */
export function connectedHostIds(sessions: Record<string, SshSessionInfo>): Set<string> {
  const ids = new Set<string>();
  for (const s of Object.values(sessions)) if (isLiveStatus(s.status)) ids.add(s.hostId);
  return ids;
}

export const useSshStore = create<SshStore>((set, get) => ({
  hosts: [],
  loaded: false,
  sessions: {},
  failedHosts: {},
  activeTransfers: {},
  setActiveTransfers: (tabId, count) =>
    set(s => {
      if ((s.activeTransfers[tabId] ?? 0) === count) return s;
      const next = { ...s.activeTransfers };
      if (count > 0) next[tabId] = count;
      else delete next[tabId];
      return { activeTransfers: next };
    }),

  load: async () => {
    // No SSH bridge (unit tests, a preload from an older build): nothing to load.
    if (!extensionIpcAvailable()) return;
    try {
      const hosts = await sshApi.list();
      set({ hosts: [...hosts].sort((a, b) => a.name.localeCompare(b.name)), loaded: true });
    } catch (err) {
      // Signed out, or the list could not be read: show nothing rather than
      // hosts belonging to whoever was signed in before.
      log.error('Failed to load SSH hosts', err);
      set({ hosts: [], loaded: true });
    }
  },

  add: async config => {
    const saved = await sshApi.add(config);
    await get().load();
    return saved;
  },

  update: async config => {
    const saved = await sshApi.update(config);
    await get().load();
    return saved;
  },

  remove: async id => {
    await sshApi.remove(id);
    // Its id would otherwise sit in Home's Recent list, taking one of its few slots.
    forgetConnection(id);
    set(s => ({
      sessions: Object.fromEntries(Object.entries(s.sessions).filter(([, v]) => v.hostId !== id)),
      failedHosts: Object.fromEntries(Object.entries(s.failedHosts).filter(([k]) => k !== id))
    }));
    await get().load();
  },

  setSessionStatus: (sessionId, hostId, status) =>
    set(s => {
      const sessions = { ...s.sessions };
      const failedHosts = { ...s.failedHosts };
      if (status.state === 'closed' || status.state === 'error') delete sessions[sessionId];
      else sessions[sessionId] = { hostId, status };
      if (status.state === 'error') failedHosts[hostId] = status.message;
      else if (status.state !== 'closed') delete failedHosts[hostId];
      return { sessions, failedHosts };
    }),

  closeSession: async sessionId => {
    try {
      await sshApi.closeSession(sessionId);
    } finally {
      set(s => ({
        sessions: Object.fromEntries(Object.entries(s.sessions).filter(([id]) => id !== sessionId))
      }));
    }
  }
}));

// Status from main reaches here even when no tab is mounted to hear its port
// (the sidebar's connected hosts, a session whose worker died).
if (typeof window !== 'undefined' && extensionIpcAvailable()) {
  sshApi.onSessionStatus(({ sessionId, hostId, status }) =>
    useSshStore.getState().setSessionStatus(sessionId, hostId, status)
  );
}
