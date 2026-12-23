import type {
  SshChannelKind,
  SshConfigCandidate,
  SshHostConfig,
  SshKnownHost,
  SshKnownHostsImport,
  SshSessionStatus
} from '@ext/ssh/shared/types';

// The SSH extension's IPC, merged into the core contract. Every channel and event here
// starts with `ssh:`, the prefix the manifest declares; preload's generic `ext` bridge carries them.
declare module '@shared/types/ipc.types' {
  interface IpcChannels {
    // SSH hosts & terminal sessions. Terminal I/O
    // does not use these: each session's bytes flow over its own MessagePort,
    // delivered to the window as an 'ssh:port' event.
    'ssh:list': { req: void; res: SshHostConfig[] };
    'ssh:add': { req: SshHostConfig; res: SshHostConfig };
    'ssh:update': { req: SshHostConfig; res: SshHostConfig };
    'ssh:remove': { req: { id: string }; res: void };
    /** Connect and authenticate with an unsaved config; the outcome arrives on the session's port. */
    'ssh:test': { req: SshHostConfig; res: { sessionId: string } };
    'ssh:open-session': {
      /** `cols`/`rows` size a terminal's pty, `intervalSec` paces a Monitor. */
      req: {
        hostId: string;
        kind: SshChannelKind;
        cols?: number;
        rows?: number;
        intervalSec?: number;
        /** A terminal's starting folder. */
        cwd?: string;
      };
      res: { sessionId: string };
    };
    /** A fresh port onto a live session; false when it no longer exists. */
    'ssh:attach': { req: { sessionId: string }; res: boolean };
    'ssh:close-session': { req: { sessionId: string }; res: void };
    'ssh:known-hosts-list': { req: void; res: SshKnownHost[] };
    'ssh:known-hosts-remove': {
      req: { host: string; port: number; keyType?: string };
      res: number;
    };
    /** Trust the keys in ~/.ssh/known_hosts (never replacing a key already trusted). */
    'ssh:known-hosts-import': { req: void; res: SshKnownHostsImport };
    /** The concrete hosts in ~/.ssh/config, for the import dialog. Parse only — nothing is run. */
    'ssh:config-scan': { req: void; res: { found: boolean; hosts: SshConfigCandidate[] } };
    /** Whether a database tunnel through this host can open without asking anything — and why not. */
    'ssh:tunnel-check': { req: { hostId: string }; res: { ok: boolean; problem?: string } };
    /** Open a link printed in a terminal — http(s) only. */
    'ssh:open-link': { req: { url: string }; res: void };
  }
}

declare module '@shared/types/ipc.events' {
  interface IpcEvents {
    'ssh:session-status': { sessionId: string; hostId: string; status: SshSessionStatus };
    /** Carries the session's MessagePort in `event.ports` (sent with `postToWindow`). */
    'ssh:port': { sessionId: string };
  }
}
