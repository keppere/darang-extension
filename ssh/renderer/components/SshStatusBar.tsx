import { useShallow } from 'zustand/react/shallow';
import { TerminalIcon } from '@host/renderer/icons';
import { StatusFacts, StatusVersionBadge, type StatusTone } from '@host/renderer/ui';
import { hostServerVersion, hostStatus, useSshStore } from '../ssh.store';
import type { TabPayloads } from '@host/renderer/tabKinds';

/**
 * The status bar's left side on an SSH tab (terminal, SFTP or monitor): the version of the server it is
 * logged in to, and nothing about any database. The host's name, address and state are in the popup.
 *
 * `useShallow` because the store's `sessions` is a new object on every status change, and this only
 * reads three strings out of it.
 */
export function SshStatusBar({
  payload
}: {
  payload: TabPayloads['ssh-terminal' | 'ssh-monitor' | 'ssh-sftp'];
}) {
  const hostId = payload.hostId;
  const host = useSshStore(s => s.hosts.find(h => h.id === hostId));
  const failure = useSshStore(s => s.failedHosts[hostId]);
  const { state, version } = useSshStore(
    useShallow(s => ({
      state: hostStatus(s.sessions, hostId),
      version: hostServerVersion(s.sessions, hostId, payload.sessionId)
    }))
  );

  const tone: StatusTone = failure
    ? 'error'
    : state === 'connecting'
      ? 'busy'
      : state === 'disconnected'
        ? 'idle'
        : 'ok';
  const label = failure
    ? 'Connection lost'
    : state === 'connecting'
      ? 'Connecting…'
      : state === 'disconnected'
        ? 'Not connected'
        : 'Connected';

  return (
    <StatusVersionBadge
      icon={<TerminalIcon width={11} height={11} />}
      // A version only names a healthy connection; one that is down says so.
      label={tone === 'ok' ? (version ?? label) : label}
      tone={tone}
      title={failure ?? (tone === 'ok' ? undefined : label)}
      popupWidth={380}
    >
      <StatusFacts
        labelWidth={110}
        rows={[
          ['State:', label],
          ['Host:', host?.name],
          [
            'Address:',
            host ? `${host.user ? `${host.user}@` : ''}${host.host}:${host.port}` : undefined
          ],
          ['Server version:', version],
          ['Environment:', host?.environment],
          ['Reason:', failure]
        ]}
      />
    </StatusVersionBadge>
  );
}
