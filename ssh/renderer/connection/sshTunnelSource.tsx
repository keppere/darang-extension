import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import type { SshHostConfig } from '@ext/ssh/shared/types';
import { bestEffort } from '@shared/utils/async';
import { Button, Select } from '@host/renderer/ui';
import { log as rootLog } from '@host/renderer/log';
import {
  FieldWithButton,
  Note,
  type DbDraft,
  type SectionProps
} from '@host/renderer/connectionDialog';
import type { TunnelSourceDef } from '@host/renderer/tunnelSources';
import { isInSelectedWorkspace } from '@host/renderer/workspaceScope';
import { useScopedSshHostsKeeping } from '../scopedHosts';
import { sshApi } from '../ssh.api';
import { useSshStore } from '../ssh.store';

const log = rootLog.child('ssh-tunnel-source');

/** A host whose login is sealed under a key this device has not unlocked cannot open a tunnel. */
const usableHosts = (hosts: SshHostConfig[]) => hosts.filter(h => !h.decryptionRequired);

function SshTunnelFields({ draft, patch, errors, ctx }: SectionProps<DbDraft>) {
  const usable = usableHosts(useScopedSshHostsKeeping(draft.sshTunnel?.hostId));
  const chosen = usable.find(h => h.id === draft.sshTunnel?.hostId);
  /** What main says about opening a tunnel through the chosen host: null while it checks. */
  const [checkResult, setCheckResult] = useState<{
    host: typeof chosen;
    check: { ok: boolean; problem?: string };
  } | null>(null);
  const check = checkResult && checkResult.host === chosen ? checkResult.check : null;

  useEffect(() => {
    if (!chosen) return;
    let live = true;
    // The same checks the tunnel makes when it opens (trusted keys, a usable
    // key file or saved password, an agent), for every hop — short of dialling.
    // Can't tell on failure: say nothing rather than warn wrongly.
    void bestEffort(
      sshApi
        .tunnelCheck(chosen.id)
        .then(result => live && setCheckResult({ host: chosen, check: result })),
      'check the SSH tunnel host',
      log
    );
    return () => {
      live = false;
    };
    // Rechecked when the host changes or its settings do (a sync, an edit).
  }, [chosen?.id, chosen]);

  return (
    <>
      <FieldWithButton
        error={errors.hostId}
        field={
          <Select
            label="SSH host"
            value={draft.sshTunnel?.hostId ?? ''}
            onChange={e => patch({ sshTunnel: { hostId: e.target.value } })}
            placeholder={usable.length ? 'Choose a host' : 'No SSH hosts saved yet'}
            className={errors.hostId ? 'border-error' : ''}
            options={usable.map(h => ({
              value: h.id,
              label: `${h.name} (${h.user}@${h.host})`
            }))}
          />
        }
        button={
          <Button
            type="button"
            onClick={async () => {
              const id = await ctx.createItem('ssh');
              if (id) patch({ sshTunnel: { hostId: id } });
            }}
          >
            <Plus size={14} /> New SSH host…
          </Button>
        }
      />
      {chosen &&
        check &&
        (check.ok ? (
          <Note>
            {chosen.name}&apos;s host key is trusted and its login is saved, so the tunnel can open
            without asking.
          </Note>
        ) : (
          <Note tone="warning">{check.problem}</Note>
        ))}
      <span className="field__hint">
        The login lives on the SSH host, so editing it updates every connection that uses it.
      </span>
    </>
  );
}

/** A database reached through a saved SSH host. */
export const sshTunnelSource: TunnelSourceDef = {
  configKey: 'sshTunnel',
  optionLabel: 'Through a saved SSH host',
  start: draft => ({
    sshTunnel: {
      hostId:
        usableHosts(useSshStore.getState().hosts).find(
          h => h.id === draft.sshTunnel?.hostId || isInSelectedWorkspace(h.projects)
        )?.id ?? ''
    }
  }),
  Fields: SshTunnelFields,
  summary: draft =>
    useSshStore.getState().hosts.find(h => h.id === draft.sshTunnel?.hostId)?.name ?? 'choose host',
  dialsFrom: draft => draft.sshTunnel?.hostId,
  discardCreated: {
    title: count => (count === 1 ? 'Remove the SSH host too?' : 'Remove the SSH hosts too?'),
    message: names => {
      const them = names.length === 1 ? 'it' : 'them';
      const quoted = names.map(name => `“${name}”`).join(', ');
      return `You saved ${quoted} while setting up this connection. Keep ${them} for other connections and terminals, or remove ${them}?`;
    },
    remove: id => useSshStore.getState().remove(id)
  }
};
