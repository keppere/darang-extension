import { showAppWindow } from '@host/renderer/uiState';

/** The SSH hosts page's actions. Loaded on first use: the page itself loads in plain Node, the UI store does not. */
export function openKnownHosts(): void {
  showAppWindow('ssh-known-hosts');
}

export function openImportSshConfig(): void {
  showAppWindow('ssh-import-config');
}
