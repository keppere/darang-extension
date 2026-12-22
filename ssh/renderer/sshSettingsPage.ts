import { Server } from 'lucide-react';
import type { SettingsPageDef } from '@host/renderer/settingsPages';
import { SETTINGS_DEFAULTS, useSettingsStore, type SettingsValues } from '@host/renderer/settings';

/** Settings → SSH hosts: trust, import and the monitor's refresh. */
export const sshSettingsPage: SettingsPageDef<'ssh'> = {
  id: 'ssh',
  title: 'SSH hosts',
  group: 'App',
  icon: Server,
  intro: 'Saved SSH hosts: terminals, SFTP, the monitor and database tunnels.',
  terms: [],
  content: {
    kind: 'settings',
    settings: [
      {
        kind: 'action',
        id: 'terminalKnownHosts',
        group: 'Trust and import',
        title: 'Known hosts…',
        description: 'The SSH host keys this device trusts — review, remove, or import',
        keywords: ['ssh', 'known_hosts', 'host key', 'fingerprint', 'trust', 'remove'],
        run: () => void import('./sshSettingsActions').then(m => m.openKnownHosts()),
        doneMessage: 'Known hosts'
      },
      {
        kind: 'enum',
        id: 'sshMonitorInterval',
        group: 'Monitor',
        title: 'Monitor refresh',
        description: 'How often an SSH host’s Monitor takes a new reading',
        keywords: ['ssh', 'monitor', 'interval', 'refresh', 'cpu', 'memory', 'resources'],
        options: [
          { value: '1', label: 'Every second' },
          { value: '2', label: 'Every 2 seconds' },
          { value: '5', label: 'Every 5 seconds' },
          { value: '10', label: 'Every 10 seconds' }
        ],
        defaultValue: SETTINGS_DEFAULTS.sshMonitorInterval,
        read: () => useSettingsStore.getState().sshMonitorInterval,
        write: value =>
          useSettingsStore
            .getState()
            .setSetting('sshMonitorInterval', value as SettingsValues['sshMonitorInterval']),
        subscribe: onChange => useSettingsStore.subscribe(onChange)
      },
      {
        kind: 'action',
        id: 'terminalImportSshConfig',
        group: 'Trust and import',
        title: 'Import hosts from ~/.ssh/config…',
        description: 'Add the hosts from your OpenSSH config as SSH connections',
        keywords: ['ssh', 'config', 'import', 'openssh', 'hosts'],
        run: () => void import('./sshSettingsActions').then(m => m.openImportSshConfig()),
        doneMessage: 'Import SSH hosts'
      }
    ]
  }
};
