import type { SshChannelKind } from '@ext/ssh/shared/types';
import { alertHostDialog } from '@host/renderer/uiState';
import { focusTab, listTabs, openTab } from '@host/renderer/tabs';
import { pushRecentConnectionId } from '@host/renderer/recentConnections';
import { useSshStore } from './ssh.store';
import { SSH_TAB_KIND } from './sshTabs';

/** The kinds of tab a saved SSH host can open. */
export type SshTabKind = SshChannelKind;

/**
 * Open a tab of `kind` on a saved SSH host — every surface that opens a host
 * (the sidebar, Home, the Explorer app, search, a terminal's own menu) comes
 * through here, so they all behave the same.
 *
 * A terminal is always a new tab: a second shell on a host is a normal thing to
 * want, and it rides the same connection without logging in again. Returns the
 * tab id, or null when the host can't be opened.
 */
export function openSshTab(
  hostId: string,
  kind: SshTabKind = 'terminal',
  /** A terminal's starting folder ("Open terminal here"). */
  cwd?: string
): string | null {
  const tabId = openHostTab(hostId, kind, cwd);
  // Home's Recent list shows hosts beside database connections.
  if (tabId) pushRecentConnectionId(hostId);
  return tabId;
}

function openHostTab(hostId: string, kind: SshTabKind, cwd?: string): string | null {
  const host = useSshStore.getState().hosts.find(h => h.id === hostId);
  if (!host) return null;
  if (host.decryptionRequired) {
    void alertHostDialog({
      title: 'Master key needed',
      message: `Unlock your master secret key to connect to ${host.name}.`
    });
    return null;
  }
  switch (kind) {
    case 'monitor': {
      // One Monitor per host: a second would only repeat the first.
      const open = listTabs('ssh-monitor').find(t => t.payload.hostId === host.id);
      if (!open) return openTab('ssh-monitor', { hostId: host.id }, { title: 'Monitor' });
      focusTab(open.tabId);
      return open.tabId;
    }
    case 'terminal':
      return openTab(
        'ssh-terminal',
        { hostId: host.id, cwd },
        { title: nextTitle('Terminal', titlesOn(host.id)) }
      );
    case 'sftp':
      // Several are fine: two folders of one server side by side is a real use.
      return openTab(
        'ssh-sftp',
        { hostId: host.id, sftp: {} },
        { title: nextTitle('SFTP', titlesOn(host.id)) }
      );
  }
}

/** The titles of every SSH tab open on a host. */
const titlesOn = (hostId: string) =>
  Object.values(SSH_TAB_KIND)
    .flatMap(kind => listTabs(kind))
    .filter(t => t.payload.hostId === hostId)
    .map(t => t.title);

/**
 * "Terminal", then "Terminal 2", "Terminal 3"… — the lowest number not in use.
 * The tab sits under its host in the sidebar, so the host's name would only
 * repeat what the section already says.
 */
export function nextTitle(base: string, taken: string[]): string {
  // A terminal's title grows what its shell says ("Terminal 2 · ~/app"):
  // only the part before it is the tab's name.
  const used = new Set(taken.map(t => t.split(' · ')[0]));
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base} ${n}`)) return `${base} ${n}`;
}
