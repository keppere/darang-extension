import type { SshChannelKind } from '@ext/ssh/shared/types';

/** An SFTP tab's folders and layout, kept across restarts. */
export interface SftpTabState {
  remotePath?: string;
  localPath?: string;
  /** Side by side, remote above local, or the remote pane alone. */
  layout?: 'side' | 'stack' | 'remote';
  /** The remote pane's share of the split, 0.2–0.8. */
  split?: number;
  /** Dotfiles shown in the server pane… */
  showHidden?: boolean;
  /** …and in this computer's, each on its own. */
  showHiddenLocal?: boolean;
}

interface SshTabPayloadBase {
  /** The saved SSH host the tab belongs to. */
  hostId: string;
  /**
   * The live session in the host's ssh-worker. Saved so a reloaded window reattaches to the same shell; after an
   * app restart it names nothing and the tab shows itself disconnected.
   */
  sessionId?: string;
}

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    /** An SSH terminal. */
    'ssh-terminal': SshTabPayloadBase & {
      /** Where the shell starts ("Open terminal here"); used once, when it opens. */
      cwd?: string;
    };
    /** A host's resource monitor, one per host. */
    'ssh-monitor': SshTabPayloadBase;
    /** A host's files, and this machine's beside them. */
    'ssh-sftp': SshTabPayloadBase & { sftp: SftpTabState };
  }
}

export type SshTabKind = 'ssh-terminal' | 'ssh-monitor' | 'ssh-sftp';

/** The tab kind that shows each session kind a tab can open. */
export const SSH_TAB_KIND: Record<SshChannelKind, SshTabKind> = {
  terminal: 'ssh-terminal',
  monitor: 'ssh-monitor',
  sftp: 'ssh-sftp'
};

export const isSshTabKind = (kind: string): kind is SshTabKind =>
  kind === 'ssh-terminal' || kind === 'ssh-monitor' || kind === 'ssh-sftp';

/** What an SSH tab's view reads: the tab and its payload, under the names the views were written with. */
export interface SshTab {
  id: string;
  title: string;
  sshHostId: string;
  sshCwd?: string;
  sftpState?: SftpTabState;
}

/** The sidebar section of one SSH host: every SSH tab open on it. */
export const sshSectionKey = (hostId: string | undefined): string => `ssh:${hostId ?? ''}`;
