import { createElement } from 'react';
import { FileInput } from 'lucide-react';
import type { ConnectionKindDef } from '@host/renderer/connectionKinds';
import { showAppWindow } from '@host/renderer/uiState';
import { useSshStore } from '../ssh.store';
import { SSH_KIND, sshFromHost } from './sshKind';

/** SSH hosts in the connection dialog: the kind, its saved hosts, and "Import" from ~/.ssh/config. */
export const sshConnectionKind: ConnectionKindDef<'ssh'> = {
  kind: SSH_KIND,
  loadSaved: id => {
    const host = useSshStore.getState().hosts.find(h => h.id === id);
    return host ? sshFromHost(host) : undefined;
  },
  pickerExtras: [
    {
      id: 'import-ssh-config',
      icon: size => createElement(FileInput, { size }),
      label: 'Import',
      blurb: 'Hosts from ~/.ssh/config',
      run: () => showAppWindow('ssh-import-config')
    }
  ]
};
