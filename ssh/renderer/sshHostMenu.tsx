import type { MenuItem } from '@host/renderer/ui';
import { connectionsTunnelledThrough } from '@host/renderer/query';
import { throughHost } from './connection/throughHost';
import { useSshStore } from './ssh.store';
import { closeTabs, listTabs } from '@host/renderer/tabs';
import { editSavedConnection, hostDialogs, newConnectionOfKind } from '@host/renderer/uiState';
import { SSH_TAB_KIND } from './sshTabs';
import { MonitorIcon, SftpIcon, TerminalIcon } from '@host/renderer/icons';
import type { ReactNode } from 'react';
import { openSshTab, type SshTabKind } from './openSshTab';
import { errorMessage } from '@shared/utils/errors';

/** Open the connection dialog on a saved SSH host. */
export function editSshHost(hostId: string): void {
  editSavedConnection(hostId);
}

/** Delete a saved host after confirming; its terminals close with it. */
export async function deleteSshHost(hostId: string): Promise<void> {
  const host = useSshStore.getState().hosts.find(h => h.id === hostId);
  if (!host) return;
  const tabs = Object.values(SSH_TAB_KIND)
    .flatMap(kind => listTabs(kind))
    .filter(t => t.payload.hostId === hostId);
  const dependents = [
    ...useSshStore.getState().hosts.filter(h => h.jumpHostId === hostId),
    ...connectionsTunnelledThrough(throughHost(hostId))
  ].map(({ name }) => name);
  const ok = await hostDialogs.confirm({
    title: `Delete ${host.name}?`,
    message:
      'The saved host and its credentials are removed from this device and your other devices.' +
      (tabs.length > 0 ? ` Its ${tabs.length} open terminal(s) will be disconnected.` : '') +
      (dependents.length > 0
        ? ` ${dependents.join(', ')} connect${dependents.length === 1 ? 's' : ''} through it` +
          ' and will need another route.'
        : ''),
    confirmText: 'Delete',
    isDangerous: true
  });
  if (!ok) return;
  try {
    // Removing the host ends its sessions first, so closing the tabs after
    // finds nothing live and does not ask a second time.
    await useSshStore.getState().remove(hostId);
    if (tabs.length > 0) await closeTabs(tabs.map(t => t.tabId));
  } catch (err) {
    await hostDialogs.alert({ title: 'Could not delete the host', message: errorMessage(err) });
  }
}

/** The tabs a host can open, in menu order. */
const OPEN_KINDS: Array<{ kind: SshTabKind; label: string; verb: string; icon: ReactNode }> = [
  { kind: 'terminal', label: 'Terminal', verb: 'Open terminal', icon: <TerminalIcon /> },
  { kind: 'monitor', label: 'Monitor', verb: 'Open monitor', icon: <MonitorIcon /> },
  { kind: 'sftp', label: 'SFTP', verb: 'Open SFTP', icon: <SftpIcon /> }
];

/**
 * What can be opened on a host — one item per tab kind. The sidebar's **+**
 * lists them as nouns ("Terminal"); host menus elsewhere with the verb
 * ("Open terminal").
 */
export function sshOpenItems(hostId: string, { verb = false } = {}): MenuItem[] {
  return OPEN_KINDS.map(k => ({
    label: verb ? k.verb : k.label,
    icon: k.icon,
    offline: true,
    onClick: () => void openSshTab(hostId, k.kind)
  }));
}

/** Editing and deleting the saved host. */
export function sshHostManageItems(hostId: string): MenuItem[] {
  return [
    { label: 'Edit host…', offline: true, onClick: () => editSshHost(hostId) },
    { divider: true },
    {
      label: 'Delete host…',
      offline: true,
      danger: true,
      onClick: () => void deleteSshHost(hostId)
    }
  ];
}

/** The actions for a saved host, wherever it is listed (Explorer, search, Home). */
export function sshHostMenu(hostId: string): MenuItem[] {
  return [
    ...sshOpenItems(hostId, { verb: true }),
    { divider: true },
    ...sshHostManageItems(hostId)
  ];
}

/** The SSH root's actions. */
export function sshRootMenu(): MenuItem[] {
  return [
    {
      label: 'New SSH host…',
      offline: true,
      onClick: () => newConnectionOfKind('ssh')
    }
  ];
}
