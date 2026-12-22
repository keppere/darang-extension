import type { ExtensionAiOutcome } from '@host/renderer/aiActions';
import { isInSelectedWorkspace } from '@host/renderer/workspaceScope';
import type { OpenSshAction } from '../shared/ai';
import { openSshTab } from './openSshTab';
import { useSshStore } from './ssh.store';

/**
 * The assistant's `open_ssh`: a host's terminal, SFTP or monitor, only ever opened. Opening may start the session the user
 * then sees; nothing is typed into it from here.
 */
export function runOpenSsh(action: OpenSshAction): ExtensionAiOutcome {
  const host = useSshStore
    .getState()
    .hosts.find(h => h.id === action.hostId && isInSelectedWorkspace(h.projects));
  if (!host) throw new Error(`SSH host "${action.hostId}" was not found.`);
  const kind = action.kind ?? 'terminal';
  const tabId = openSshTab(host.id, kind);
  if (!tabId) {
    throw new Error(
      `${host.name} could not be opened${host.decryptionRequired ? ': the master key is locked' : ''}.`
    );
  }
  return { tabId, hostId: host.id, kind };
}
