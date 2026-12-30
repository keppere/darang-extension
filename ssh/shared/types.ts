// ──────────────────────────────────────────────
// SSH types shared between main, the ssh-worker utility process and renderer.
// ──────────────────────────────────────────────

import type { DbEnvironment } from '@shared/types/connection.types';
import type { FileEntry, FileListing } from '@shared/types/files.types';

export type { FileEntry, FileListing };

/** The `dialect` column value of an SSH host row (`manifest.connectionKinds`). */
export const SSH_CONNECTION_KIND = 'ssh';

export type SshAuthMethod = 'password' | 'privateKey' | 'agent' | 'keyboardInteractive';

export interface SshAuthConfig {
  method: SshAuthMethod;
  /** Saved password. Absent (or `savePassword: false`) → asked for on each connect. */
  password?: string;
  /** False → never saved; the worker prompts for it every time. Defaults to true. */
  savePassword?: boolean;
  /**
   * Key file path. Paths under the home directory are stored `~`-relative so a
   * synced host resolves on every OS; expanded by the worker at connect time.
   */
  privateKeyPath?: string;
  /** Opt-in inline key ("Store key in Darang"): sealed in the payload and synced. */
  privateKey?: string;
  /** Key passphrase. Absent → asked for when the key turns out to be encrypted. */
  passphrase?: string;
}

/**
 * A saved SSH host. Stored as a `connections` row with `dialect = 'ssh'`, but
 * deliberately not a `ConnectionConfig`: it has no databases, schema or queries.
 */
/**
 * What a host uses for a setting it leaves unset. One source for the worker
 * (what actually happens) and the connection dialog (what it shows), so the two
 * can't drift. The optional settings (keep-alive, TERM, scrollback) are stored
 * only when they differ from these; `port` is a required field, always stored.
 */
export const SSH_HOST_DEFAULTS = {
  port: 22,
  keepaliveIntervalSec: 30,
  term: 'xterm-256color',
  scrollback: 5000
} as const;

export interface SshHostConfig {
  id: string;
  name: string;
  kind: 'ssh';
  host: string;
  port: number;
  user: string;
  auth: SshAuthConfig;
  /** Seconds between keep-alive probes. Default 30; 0 turns them off. */
  keepaliveIntervalSec?: number;
  /**
   * Also allow SHA-1 algorithms (ssh-rsa host keys, hmac-sha1, SHA-1 key
   * exchange) — for old appliances only. Off by default, as in OpenSSH 8.8+.
   */
  legacyAlgorithms?: boolean;
  /** Sent to the shell once it opens, followed by a newline. */
  startupCommand?: string;
  terminal?: {
    /** `TERM` requested for the pty. Default 'xterm-256color'. */
    term?: string;
    /** Scrollback lines kept for reattach. Default 5000. */
    scrollback?: number;
  };
  projects?: Array<{ id: string; name: string }>;
  color?: string;
  environment?: DbEnvironment;
  includeInDefault?: boolean;
  /** Connect through this saved host first (OpenSSH's ProxyJump). */
  jumpHostId?: string;
  /**
   * The jump host, resolved by main for a connection (and its own `jump`, for
   * a chain). Never stored — only `jumpHostId` is.
   */
  jump?: SshHostConfig;
  /** Local port forwards (`ssh -L`), open while the host is connected. */
  forwards?: SshPortForward[];
  /** Remote port forwards (`ssh -R`). */
  remoteForwards?: SshRemoteForward[];
  /** Dynamic SOCKS5 port forwards (`ssh -D`). */
  dynamicForwards?: SshDynamicForward[];
  /** Set by `ssh:list` when the master key could not open this row. */
  decryptionRequired?: boolean;
}

export type SshForwardState =
  | (SshPortForward & { type: 'local'; state: 'listening' | 'error'; error?: string })
  | (SshRemoteForward & {
      type: 'remote';
      state: 'listening' | 'error';
      error?: string;
      actualRemotePort?: number;
    })
  | (SshDynamicForward & { type: 'dynamic'; state: 'listening' | 'error'; error?: string });

/** `ssh -L 127.0.0.1:localPort:remoteHost:remotePort` — always bound to loopback. */
export interface SshPortForward {
  id: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
}

export interface SshRemoteForward {
  id: string;
  remotePort: number; // 0 = dynamically allocated by server
  remoteBindAddress?: string; // default '127.0.0.1'; '0.0.0.0' for all interfaces
  targetHost: string; // local host to reach, default '127.0.0.1'
  targetPort: number; // local port on targetHost
  /**
   * The remote machine (and anyone who can reach the forwarded port) gets to reach `targetHost`.
   * A target that is not loopback is refused unless the user confirmed this explicitly.
   */
  allowNonLoopbackTarget?: boolean;
}

export interface SshDynamicForward {
  id: string;
  localPort: number;
}

export type SshSessionStatus =
  | { state: 'connecting' }
  | { state: 'authenticating' }
  /**
   * `serverVersion`: the software the server names in its SSH identification (`OpenSSH_9.6p1`), when it
   * could be read. Remote text, sanitised and short.
   */
  | { state: 'ready'; serverVersion?: string }
  | { state: 'closed'; exitCode?: number; signal?: string; reason?: string }
  | { state: 'error'; message: string; code?: string };

/** SHA-256 fingerprint in OpenSSH form (`SHA256:…`, unpadded base64) plus the key type. */
export interface SshHostKeyInfo {
  keyType: string;
  fingerprint: string;
}

export type SshPrompt =
  | {
      kind: 'hostkey-unknown';
      host: string;
      port: number;
      key: SshHostKeyInfo;
      /** Key types already trusted for this host — present when the server offers a new type. */
      knownTypes: string[];
    }
  | {
      kind: 'hostkey-mismatch';
      host: string;
      port: number;
      key: SshHostKeyInfo;
      /** The fingerprint that was trusted for this key type. */
      expectedFingerprint: string;
    }
  | {
      kind: 'password';
      user: string;
      host: string;
      port: number;
      /** The server refused the password tried before this question. */
      retry: boolean;
    }
  | { kind: 'passphrase'; keyLabel: string; retry: boolean }
  | {
      kind: 'keyboard-interactive';
      /** Who is asking: with jump hosts, the hop the answers go to. */
      user: string;
      host: string;
      name: string;
      instructions: string;
      prompts: Array<{ prompt: string; echo: boolean }>;
    };

export type SshPromptAnswer =
  | { kind: 'hostkey'; decision: 'accept-save' | 'accept-once' | 'reject' }
  | { kind: 'secret'; value: string | null }
  | { kind: 'keyboard-interactive'; answers: string[] | null };

/** Everything that crosses a session's MessagePort, in either direction. */
export type SshPortMessage =
  // worker → renderer
  | { t: 'data'; data: Uint8Array }
  | { t: 'replay'; data: string }
  | { t: 'status'; status: SshSessionStatus }
  | { t: 'prompt'; promptId: string; prompt: SshPrompt }
  /** The host's port forwards and whether each is listening. */
  | { t: 'forwards'; forwards: SshForwardState[] }
  | { t: 'monitor-info'; info: SshMonitorInfo }
  | { t: 'monitor-sample'; sample: SshMonitorSample }
  /** The samples so far (the last few minutes), sent to a tab that attaches. */
  | { t: 'monitor-history'; samples: SshMonitorSample[] }
  /** The Monitor can't run here; `unsupported` when the server isn't Linux. */
  | { t: 'monitor-error'; message: string; unsupported?: boolean }
  | { t: 'sftp-res'; id: string; ok: true; result: unknown }
  | { t: 'sftp-res'; id: string; ok: false; error: string; code?: string }
  /**
   * The tab's transfers — on attach, and on every change (throttled). A batch
   * of thousands lists what's running, the next queued and the finished ones
   * kept; `counts` covers every one.
   */
  | { t: 'sftp-transfers'; transfers: SftpTransfer[]; counts: SftpTransferCounts }
  | { t: 'sftp-conflict'; conflictId: string; conflict: SftpConflict }
  /** Where the session is being logged now (null: not logging), or why logging stopped. */
  | { t: 'log-state'; path: string | null; error?: string }
  // renderer → worker
  | { t: 'input'; data: string; binary?: boolean }
  | { t: 'resize'; cols: number; rows: number }
  /** Bytes (for `data`) or characters (for `replay`) xterm has finished writing. */
  | { t: 'ack'; bytes: number }
  /** The tab is letting go of this port (unmounting); the session keeps running. */
  | { t: 'detach' }
  /** Append all session output to this file (null: stop) — PuTTY's session logging. */
  | { t: 'log'; path: string | null }
  /** Lines of scrollback to keep — the worker's screen is what a reattach replays. */
  | { t: 'scrollback'; lines: number }
  | { t: 'prompt-answer'; promptId: string; answer: SshPromptAnswer }
  /** Seconds between Monitor samples. */
  | { t: 'monitor-interval'; seconds: number }
  | { t: 'sftp-req'; id: string; req: SftpRequest }
  | {
      t: 'sftp-conflict-answer';
      conflictId: string;
      decision: SftpConflictDecision;
      /** Use this decision for the rest of the same batch. */
      applyToAll: boolean;
    };

// ── Monitor ─────────────────────────────────────

/** What the Monitor learns about a server once, when it starts. */
export interface SshMonitorInfo {
  kernel: string;
  arch: string;
  /** e.g. "Ubuntu 18.04.6 LTS"; empty when the server doesn't say. */
  os: string;
  cpus: number;
}

export interface SshMonitorProcess {
  pid: number;
  user: string;
  command: string;
  /** Percent of one core since the last sample (top's convention: can exceed 100). */
  cpu: number;
  /** Percent of total memory. */
  mem: number;
  /** Resident memory, bytes. */
  rss: number;
}

export interface SshMonitorDisk {
  filesystem: string;
  mount: string;
  /** Bytes. */
  total: number;
  used: number;
  available: number;
}

/** One reading of a server's resources. Rates and CPU are over the last interval. */
export interface SshMonitorSample {
  /** Epoch ms, this machine's clock. */
  at: number;
  uptimeSec: number;
  load: [number, number, number];
  /** Percent of all CPUs. */
  cpu: { total: number; user: number; system: number; iowait: number };
  /** Bytes. */
  memory: { total: number; used: number };
  swap: { total: number; used: number };
  disks: SshMonitorDisk[];
  /** Bytes per second, and bytes since boot; loopback excluded. */
  net: { rxRate: number; txRate: number; rxTotal: number; txTotal: number };
  /** The busiest processes by CPU and by memory (at most 50 rows). */
  processes: SshMonitorProcess[];
}

// ── SFTP ────────────────────────────────────────

/** What an SFTP tab asks its session, over the session's port. */
export type SftpRequest =
  /** The login's home directory. */
  | { op: 'home' }
  /**
   * The folder the user typed, made absolute: `~` and `~/x` from the login's
   * home, anything relative from `from` (the folder the pane shows). Rejects
   * what isn't a folder.
   */
  | { op: 'realpath'; path: string; from?: string }
  | { op: 'list'; path: string }
  | { op: 'mkdir'; path: string }
  /** Create an empty file; fails if something is already there. */
  | { op: 'touch'; path: string }
  | { op: 'rename'; from: string; to: string }
  /** Recursive for folders; links are removed, never followed. */
  | { op: 'delete'; paths: string[] }
  /** Queue these remote files/folders for download into a local folder. */
  | { op: 'download'; paths: string[]; localDir: string }
  /** Queue these local files/folders for upload into a remote folder. */
  | { op: 'upload'; paths: string[]; remoteDir: string }
  /** Download one file to a private temp folder; the result is its local path. */
  | { op: 'openTemp'; path: string }
  | { op: 'cancel'; transferId: string }
  /** Stop every queued and running transfer of the tab. */
  | { op: 'cancelAll' }
  | { op: 'retry'; transferId: string }
  /** Forget finished, failed, cancelled and skipped transfers. */
  | { op: 'clearFinished' };

/** What each SFTP request resolves to. */
export interface SftpResults {
  home: string;
  realpath: string;
  list: FileListing;
  mkdir: void;
  touch: void;
  rename: void;
  delete: { deleted: number };
  download: void;
  upload: void;
  openTemp: string;
  cancel: void;
  cancelAll: void;
  retry: void;
  clearFinished: void;
}

export type SftpTransferState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'skipped';

/** One file moving between this machine and a server. */
export interface SftpTransfer {
  id: string;
  direction: 'download' | 'upload';
  /** Where it sits in what the user picked ("logs/app.log"). */
  name: string;
  /** Full source and target paths. */
  source: string;
  target: string;
  bytes: number;
  total: number;
  /** Bytes per second, while running. */
  rate: number;
  state: SftpTransferState;
  /** Why it failed or was skipped. */
  error?: string;
  /** Not something Retry can redo (a folder that couldn't be read). */
  noRetry?: boolean;
}

/** How many of a tab's transfers are in each state — all of them, not just those listed. */
export type SftpTransferCounts = Record<SftpTransferState, number>;

export type SftpConflictDecision = 'overwrite' | 'skip' | 'rename' | 'overwrite-newer';

/** A transfer's target already exists; the user decides. */
export interface SftpConflict {
  direction: 'download' | 'upload';
  name: string;
  target: string;
  existing: { size: number; mtime: number };
  incoming: { size: number; mtime: number };
}

/** A host found in ~/.ssh/config, offered for import. */
export interface SshConfigCandidate {
  alias: string;
  host: string;
  port: number;
  user?: string;
  /** Stored form (`~/…`): the config's IdentityFile, or a default key that exists on this device. */
  identityFile?: string;
  proxyJump?: string;
}

/** The outcome of importing ~/.ssh/known_hosts. */
export interface SshKnownHostsImport {
  /** False when there is no known_hosts file to import. */
  found: boolean;
  imported: number;
  alreadyTrusted: number;
  /** A different key is already trusted for that host and type — left as it is. */
  conflicts: number;
  /** Hashed entries that matched no host saved in Darang. */
  hashedUnmatched: number;
  /** Keys the file revokes (@revoked) — refused from now on, for every host. */
  revoked: number;
  skipped: number;
}

/** A trusted host key, as stored in the local `ssh_known_hosts` table. */
export interface SshKnownHost {
  host: string;
  port: number;
  keyType: string;
  keyBase64: string;
  fingerprint: string;
  addedAt: string;
  /**
   * A revoked key (@revoked in ~/.ssh/known_hosts): refused for every host.
   * Lookups include these alongside the host's trusted keys.
   */
  revoked?: boolean;
}

/**
 * What a session on a host is: a login shell, the resource monitor, or an SFTP
 * browser. Each is a tab kind of its own, and all of a host's sessions share
 * one connection (one login, one 2FA).
 */
export type SshChannelKind = 'terminal' | 'monitor' | 'sftp';

export const SSH_CHANNEL_KINDS: readonly SshChannelKind[] = ['terminal', 'monitor', 'sftp'];

/** Main → ssh-worker control messages (parentPort). Session ports ride along as `ports[0]`. */
export type SshWorkerCommand =
  | {
      type: 'open-session';
      sessionId: string;
      kind: SshChannelKind;
      config: SshHostConfig;
      /** The pty size — terminals only. */
      cols: number;
      rows: number;
      /** Seconds between samples — the Monitor only. */
      intervalSec?: number;
      /** Folder a terminal starts in ("Open terminal here"). */
      cwd?: string;
      /** Connect and authenticate only, then close — the dialog's Test button. */
      testOnly?: boolean;
    }
  | { type: 'attach'; sessionId: string }
  | { type: 'close-session'; sessionId: string }
  | { type: 'known-hosts'; requestId: string; entries: SshKnownHost[] }
  /** Open a headless `agent` session: no port, no prompts (see {@link SshAgentRequest}). */
  | { type: 'agent-open'; sessionId: string; config: SshHostConfig }
  | { type: 'agent-request'; sessionId: string; requestId: string; request: SshAgentRequest }
  /** Stop a running agent request (its signal was aborted). */
  | { type: 'agent-abort'; requestId: string };

/** ssh-worker → main messages. */
export type SshWorkerEvent =
  | { type: 'known-hosts-lookup'; requestId: string; host: string; port: number }
  | { type: 'known-hosts-save'; entry: Omit<SshKnownHost, 'addedAt'> }
  | { type: 'session-status'; sessionId: string; status: SshSessionStatus }
  /** The host connection has ended and no session remains — the worker can be stopped. */
  | { type: 'idle' }
  | { type: 'agent-opened'; sessionId: string; outcome: SshAgentOpenOutcome }
  | { type: 'agent-response'; requestId: string; outcome: SshAgentOutcome };

// ── Headless agent sessions (the AI assistant) ──────────────────

/**
 * Why a headless session could not open. `needs-user`: something only a person can answer (an
 * untrusted or changed host key, a password or passphrase that is not saved, a one-time code) —
 * connect the host once in Darang. `unreachable`: the host could not be reached or refused the
 * saved credentials.
 */
export type SshAgentOpenFailure = 'needs-user' | 'unreachable';

export type SshAgentOpenOutcome =
  { ok: true } | { ok: false; kind: SshAgentOpenFailure; error: string };

/** What the assistant asks a host. Caps are decided by the caller and enforced in the worker. */
export type SshAgentRequest =
  /** One command on an exec channel: no pty, no stdin, nothing else set. */
  | { op: 'exec'; command: string; timeoutMs: number; maxBytes: number }
  | { op: 'list'; path: string; maxEntries: number }
  | { op: 'stat'; path: string }
  | { op: 'read'; path: string; maxBytes: number }
  | { op: 'monitor' };

export interface SshAgentExecResult {
  /** Decoded as UTF-8 (invalid bytes become U+FFFD); at most `maxBytes` of it. */
  stdout: string;
  stderr: string;
  /** Null when the command was killed by a signal, timed out or was aborted. */
  exitCode: number | null;
  signal?: string;
  /** Per stream: more output was produced than `maxBytes`; the rest was discarded. */
  truncated: { stdout: boolean; stderr: boolean };
  /** Bytes the command wrote per stream, counting what was discarded. */
  bytes: { stdout: number; stderr: number };
  timedOut: boolean;
  aborted: boolean;
}

export interface SshAgentListResult {
  path: string;
  /** Sorted by name, at most `maxEntries`. */
  entries: FileEntry[];
  /** How many entries the folder holds (capped at the SFTP tab's listing limit). */
  total: number;
  /** The folder holds more than the listing limit. */
  overLimit: boolean;
}

export type SshAgentStatResult =
  | { exists: false; path: string }
  | {
      exists: true;
      path: string;
      kind: FileEntry['kind'];
      /** For a link: what it points at. */
      linkTo?: FileEntry['linkTo'];
      size: number;
      /** Epoch ms. */
      mtime: number;
      mode: number;
    };

export interface SshAgentReadResult {
  path: string;
  /** UTF-8 text of the first `bytesRead` bytes. */
  content: string;
  bytesRead: number;
  /** The file has more bytes than were read. */
  truncated: boolean;
}

export type SshAgentMonitorResult =
  | { unsupported: true; message: string }
  | { unsupported: false; info: SshMonitorInfo; sample: SshMonitorSample };

export interface SshAgentResults {
  exec: SshAgentExecResult;
  list: SshAgentListResult;
  stat: SshAgentStatResult;
  read: SshAgentReadResult;
  monitor: SshAgentMonitorResult;
}

/**
 * Error codes of a failed agent request. `is-directory`, `binary` and `special-file` are refusals
 * by the read rules; the others say what went wrong.
 */
export type SshAgentErrorCode =
  | 'not-found'
  | 'permission-denied'
  | 'is-directory'
  | 'special-file'
  | 'binary'
  | 'closed'
  | 'failed';

export type SshAgentOutcome =
  | { ok: true; result: SshAgentResults[keyof SshAgentResults] }
  | { ok: false; code: SshAgentErrorCode; error: string };
