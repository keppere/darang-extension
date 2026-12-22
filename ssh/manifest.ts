import type { ExtensionManifest } from '@host/shared/extension';
import { SSH_LOCAL_TABLES } from './shared/localTables';
import { SSH_CONNECTION_KIND } from './shared/types';

export const manifest: ExtensionManifest = {
  id: 'ssh',
  label: 'SSH hosts',
  description:
    'SSH hosts: a terminal, SFTP file browsing, a system monitor and SSH tunnels for your database connections.',
  version: '1.1.0',
  // Keeps startup: provides DB tunnel provider, saved host lists, AI tools and legacy tab restore at boot.
  activation: ['startup'],
  ipc: { prefixes: ['ssh:'], portEvents: ['ssh:port'] },
  workers: { 'ssh-worker': 'main/ssh.worker.ts' },
  connectionKinds: [
    {
      id: SSH_CONNECTION_KIND,
      listedByLegacyServers: true,
      tunnelConfigKey: 'sshTunnel',
      label: 'SSH host',
      blurb: 'Terminal, SFTP & tunnels',
      family: 'remote',
      order: 10
    }
  ],
  settingsPages: [
    {
      id: 'ssh',
      title: 'SSH hosts',
      group: 'App',
      intro: 'Saved SSH hosts: terminals, SFTP, the monitor and database tunnels.',
      connectionKind: SSH_CONNECTION_KIND,
      order: 10
    }
  ],
  localTables: SSH_LOCAL_TABLES,
  // The DB worker opens a database's SSH tunnel itself.
  dbTunnelOpeners: { ssh: 'main/dbTunnelOpener.ts' }
};
