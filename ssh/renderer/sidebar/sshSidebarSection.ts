import { TerminalIcon } from '@host/renderer/icons';
import type { SidebarSectionDef } from '@host/renderer/sidebarSections';
import { hostStatus, useSshStore } from '../ssh.store';
import { editSshHost, sshOpenItems } from '../sshHostMenu';
import { sshSectionKey } from '../sshTabs';

/** One SSH host in the sidebar, with every tab open on it beneath: the SSH counterpart of a database session. */
export const sshSidebarSection: SidebarSectionDef = {
  prefix: sshSectionKey(''),
  kindLabel: 'SSH host',
  closeLabel: 'this host',
  useHeader: hostId => {
    const host = useSshStore(s => s.hosts.find(h => h.id === hostId));
    const status = useSshStore(s => hostStatus(s.sessions, hostId));
    return {
      // The tabs' own titles ("Terminal") aren't a name for the host.
      name: host?.name ?? 'SSH host',
      detail: host
        ? `${host.user}@${host.host}${host.port && host.port !== 22 ? `:${host.port}` : ''}`
        : '',
      status,
      Icon: TerminalIcon,
      exists: !!host
    };
  },
  openItems: (hostId, { verb }) => sshOpenItems(hostId, { verb }),
  menuItems: hostId => [{ label: 'Edit host…', onClick: () => editSshHost(hostId) }]
};
