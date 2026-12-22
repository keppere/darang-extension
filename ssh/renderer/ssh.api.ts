// ──────────────────────────────────────────────
// bridge/ssh.api.ts — SSH hosts, sessions, and session ports
// ──────────────────────────────────────────────

import type { IpcRequest } from '@shared/types/ipc.types';
import type { IpcEvents } from '@shared/types/ipc.events';
import type { SshHostConfig } from '@ext/ssh/shared/types';
import { isRecord } from '@shared/utils/guards';
import { extensionInvoke, onExtensionEvent, onExtensionPort } from '@host/renderer/ipc';

export const sshApi = {
  list: () => extensionInvoke('ssh:list'),
  add: (config: SshHostConfig) => extensionInvoke('ssh:add', config),
  update: (config: SshHostConfig) => extensionInvoke('ssh:update', config),
  remove: (id: string) => extensionInvoke('ssh:remove', { id }),
  test: (config: SshHostConfig) => extensionInvoke('ssh:test', config),
  openSession: (req: IpcRequest<'ssh:open-session'>) => extensionInvoke('ssh:open-session', req),
  attach: (sessionId: string) => extensionInvoke('ssh:attach', { sessionId }),
  closeSession: (sessionId: string) => extensionInvoke('ssh:close-session', { sessionId }),
  listKnownHosts: () => extensionInvoke('ssh:known-hosts-list'),
  removeKnownHost: (host: string, port: number, keyType?: string) =>
    extensionInvoke('ssh:known-hosts-remove', { host, port, keyType }),
  openLink: (url: string) => extensionInvoke('ssh:open-link', { url }),
  importKnownHosts: () => extensionInvoke('ssh:known-hosts-import'),
  scanSshConfig: () => extensionInvoke('ssh:config-scan'),
  tunnelCheck: (hostId: string) => extensionInvoke('ssh:tunnel-check', { hostId }),
  onSessionStatus: (callback: (data: IpcEvents['ssh:session-status']) => void) =>
    onExtensionEvent('ssh:session-status', callback)
};

// ── Session ports ─────────────────────────────
//
// Main posts each session's MessagePort to this window, and preload re-posts it
// into the page (see electron/preload.ts). It can land before the invoke that
// asked for it resolves, so ports wait here until their tab claims them.

const UNCLAIMED_PORT_TTL_MS = 30_000;

const arrived = new Map<string, MessagePort>();
const waiting = new Map<string, (port: MessagePort) => void>();

function deliver(sessionId: string, port: MessagePort): void {
  const claim = waiting.get(sessionId);
  if (claim) {
    waiting.delete(sessionId);
    claim(port);
    return;
  }
  arrived.get(sessionId)?.close();
  arrived.set(sessionId, port);
  // Nobody asked for it (the tab closed in between): don't hold the channel open.
  setTimeout(() => {
    if (arrived.get(sessionId) === port) {
      arrived.delete(sessionId);
      port.close();
    }
  }, UNCLAIMED_PORT_TTL_MS);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  onExtensionPort('ssh:port', (payload, ports) => {
    const port = ports[0];
    const sessionId = isRecord(payload) ? payload.sessionId : undefined;
    if (port && typeof sessionId === 'string') deliver(sessionId, port);
  });
}

/** The port for `sessionId` — immediately if it already arrived, otherwise when it does. */
export function claimSessionPort(sessionId: string, timeoutMs = 15_000): Promise<MessagePort> {
  const ready = arrived.get(sessionId);
  if (ready) {
    arrived.delete(sessionId);
    return Promise.resolve(ready);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (waiting.get(sessionId) === claim) waiting.delete(sessionId);
      reject(new Error('The SSH session did not respond.'));
    }, timeoutMs);
    const claim = (port: MessagePort) => {
      clearTimeout(timer);
      resolve(port);
    };
    waiting.set(sessionId, claim);
  });
}
