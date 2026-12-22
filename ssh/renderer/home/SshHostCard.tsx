import type { MenuItem } from '@host/renderer/ui';
import { TerminalIcon } from '@host/renderer/icons';
import {
  ResourceCard,
  workspaceMenuItems,
  type CardStatus,
  type UsedAt
} from '@host/renderer/homeResources';
import { hostDialogs } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import { isLiveStatus, useSshStore } from '../ssh.store';
import { openSshTab } from '../openSshTab';
import { sshHostManageItems, sshHostMenu, sshOpenItems } from '../sshHostMenu';

/** A saved SSH host on Home: its live state, a click opens a terminal, and the ⋯ menu. Nothing once it is deleted. */
export function SshHostCard({ id, lastOpenedAt, now }: { id: string } & UsedAt) {
  const host = useSshStore(s => s.hosts.find(h => h.id === id));
  const status = useSshStore((s): CardStatus => {
    const live = Object.values(s.sessions)
      .filter(session => session.hostId === id)
      .map(session => session.status)
      .filter(isLiveStatus);
    if (live.some(l => l.state === 'ready')) return 'connected';
    if (live.length > 0) return 'connecting';
    // Nothing live: a login that failed (wrong password, nothing listening) is still on record.
    return s.failedHosts[id] !== undefined ? 'error' : 'disconnected';
  });
  const failure = useSshStore(s => s.failedHosts[id]);
  if (!host) return null;

  const target = `${host.user ? `${host.user}@` : ''}${host.host}${host.port !== 22 ? `:${host.port}` : ''}`;

  const getMenuItems = (): MenuItem[] => {
    // A locked host can't be saved again without wiping its sealed secrets.
    if (host.decryptionRequired) return sshHostMenu(host.id);
    return [
      ...sshOpenItems(host.id, { verb: true }),
      ...workspaceMenuItems(host.projects, async projects => {
        try {
          const saved = useSshStore.getState().hosts.find(h => h.id === host.id) ?? host;
          await useSshStore.getState().update({ ...saved, projects });
        } catch (err) {
          await hostDialogs.alert({
            title: 'Could not update the host',
            message: errorMessage(err)
          });
        }
      }),
      { divider: true },
      ...sshHostManageItems(host.id)
    ];
  };

  return (
    <ResourceCard
      icon={<TerminalIcon width={18} height={18} />}
      name={host.name}
      subtitle={target || 'SSH host'}
      kind="ssh"
      kindLabel="SSH host"
      environment={host.environment}
      color={host.color}
      status={status}
      statusDetail={status === 'error' ? failure : undefined}
      lastOpenedAt={lastOpenedAt}
      now={now}
      onOpen={() => openSshTab(host.id)}
      getMenuItems={getMenuItems}
    />
  );
}
