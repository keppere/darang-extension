// ──────────────────────────────────────────────
// ssh.worker.ts (built as ssh-worker.js) — one utility process per connected SSH host.
//
// Owns the ssh2 client and every terminal session on it. Terminal I/O never
// passes through the main process: each session talks to its renderer tab
// directly over a MessagePort that main hands both ends of. Main is only asked
// for what lives in the local database — the trusted host keys.
// ──────────────────────────────────────────────

import { randomUUID } from 'crypto';
import { Client } from 'ssh2';
import type { SshKnownHost, SshWorkerCommand, SshWorkerEvent } from '@ext/ssh/shared/types';
import { SshHostConnection } from './SshHostConnection';
import { keyFileWarning, readKeyFile } from '@host/main/keyPath';
import type { SessionPort } from './SessionBase';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('ssh-worker');

interface WorkerParentPort {
  on(
    event: 'message',
    listener: (e: { data: SshWorkerCommand; ports: SessionPort[] }) => void
  ): void;
  postMessage(message: SshWorkerEvent): void;
}

const parentPort: WorkerParentPort | null = process.parentPort;
if (!parentPort) {
  log.error('parentPort is not available; this script must run as a utility process');
  process.exit(1);
}

const pendingLookups = new Map<string, (entries: SshKnownHost[]) => void>();

const connection = new SshHostConnection({
  lookupKnownHosts: (host, port) =>
    new Promise(resolve => {
      const requestId = randomUUID();
      pendingLookups.set(requestId, resolve);
      parentPort.postMessage({ type: 'known-hosts-lookup', requestId, host, port });
    }),
  saveKnownHost: entry => parentPort.postMessage({ type: 'known-hosts-save', entry }),
  reportStatus: (sessionId, status) =>
    parentPort.postMessage({ type: 'session-status', sessionId, status }),
  onIdle: () => parentPort.postMessage({ type: 'idle' }),
  readFile: readKeyFile,
  keyFileWarning: path => keyFileWarning(path),
  createClient: () => new Client(),
  env: { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK, platform: process.platform }
});

parentPort.on('message', e => {
  const cmd = e.data;
  const port = e.ports?.[0];
  switch (cmd.type) {
    case 'open-session':
      if (!port) return;
      if (cmd.kind === 'terminal' || cmd.testOnly) {
        connection.openSession(
          cmd.sessionId,
          cmd.config,
          cmd.cols,
          cmd.rows,
          port,
          cmd.testOnly,
          cmd.cwd
        );
      } else if (cmd.kind === 'sftp') {
        connection.openSftp(cmd.sessionId, cmd.config, port);
      } else if (cmd.kind === 'monitor') {
        connection.openMonitor(cmd.sessionId, cmd.config, cmd.intervalSec ?? 2, port);
      } else {
        // A kind this worker can't open yet — say so on the port, never hang.
        // (Not closed here: that could drop the message; the tab lets go of it.)
        port.postMessage({
          t: 'status',
          status: { state: 'error', message: `Unsupported SSH session kind: ${cmd.kind}` }
        });
      }
      return;
    case 'attach':
      if (port) connection.attach(cmd.sessionId, port);
      return;
    case 'close-session':
      connection.closeSession(cmd.sessionId);
      return;
    case 'agent-open':
      connection.openAgent(cmd.sessionId, cmd.config, outcome =>
        parentPort.postMessage({ type: 'agent-opened', sessionId: cmd.sessionId, outcome })
      );
      return;
    case 'agent-request':
      void connection
        .agentRequest(cmd.sessionId, cmd.requestId, cmd.request)
        .then(outcome =>
          parentPort.postMessage({ type: 'agent-response', requestId: cmd.requestId, outcome })
        );
      return;
    case 'agent-abort':
      connection.abortAgent(cmd.requestId);
      return;
    case 'known-hosts': {
      const resolve = pendingLookups.get(cmd.requestId);
      pendingLookups.delete(cmd.requestId);
      resolve?.(cmd.entries);
      return;
    }
  }
});

process.on('uncaughtException', err => {
  // State after an unexpected throw can't be trusted. Exit loudly; main marks
  // this host's sessions as lost and each tab offers to reconnect.
  log.error('uncaught exception', err);
  process.exit(1);
});
