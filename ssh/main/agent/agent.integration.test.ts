/**
 * The assistant's headless session against real OpenSSH servers from e2e/ssh-lab (Ubuntu 18.04 and
 * Alpine). Start them with `e2e/ssh-lab/lab.sh up` and run with the SSH_LAB variable it prints;
 * skipped otherwise.
 */
import { readFile } from 'fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from 'ssh2';
import type {
  SshAgentOpenOutcome,
  SshAgentOutcome,
  SshAgentRequest,
  SshAgentResults,
  SshHostConfig,
  SshKnownHost
} from '@ext/ssh/shared/types';
import { SshHostConnection } from '../SshHostConnection';
import { hostKeyInfo } from '../hostKeys';

vi.setConfig({ testTimeout: 60_000 });

const LAB = (process.env.SSH_LAB ?? '').split(',').filter(Boolean);

let connections: SshHostConnection[] = [];
afterEach(() => {
  for (const c of connections) c.shutdown();
  connections = [];
});

/** The key the server presents — what a person would have trusted once in a terminal. */
function fetchHostKey(host: string, port: number): Promise<SshKnownHost> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    client.on('error', reject);
    client.connect({
      host,
      port,
      username: 'ada',
      hostVerifier: ((key: Buffer, verify: (ok: boolean) => void) => {
        const info = hostKeyInfo(key);
        resolve({
          host,
          port,
          keyType: info.keyType,
          keyBase64: key.toString('base64'),
          fingerprint: info.fingerprint,
          addedAt: 'now'
        });
        verify(false);
      }) as never
    });
  });
}

function connectionWith(known: SshKnownHost[]) {
  const connection = new SshHostConnection({
    lookupKnownHosts: async () => known,
    saveKnownHost: () => {},
    reportStatus: () => {},
    onIdle: () => {},
    readFile: path => readFile(path),
    createClient: () => new Client(),
    env: { platform: process.platform }
  });
  connections.push(connection);
  return connection;
}

async function open(
  connection: SshHostConnection,
  config: SshHostConfig
): Promise<SshAgentOpenOutcome> {
  let outcome: SshAgentOpenOutcome | undefined;
  connection.openAgent('a1', config, o => (outcome = o));
  const deadline = Date.now() + 30_000;
  while (!outcome) {
    if (Date.now() > deadline) throw new Error('timed out opening');
    await new Promise(r => setTimeout(r, 50));
  }
  return outcome;
}

let n = 0;
async function ask<Op extends SshAgentRequest['op']>(
  connection: SshHostConnection,
  request: Extract<SshAgentRequest, { op: Op }>
): Promise<SshAgentResults[Op]> {
  const outcome: SshAgentOutcome = await connection.agentRequest('a1', `r${n++}`, request);
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.error}`);
  return outcome.result as SshAgentResults[Op];
}

const hostConfig = (target: string, auth: SshHostConfig['auth']): SshHostConfig => {
  const [host, port] = target.split(':');
  return { id: target, name: target, kind: 'ssh', host, port: Number(port), user: 'ada', auth };
};

describe.skipIf(LAB.length === 0)('agent session on real OpenSSH', () => {
  for (const target of LAB) {
    describe(target, () => {
      const auth: SshHostConfig['auth'] = { method: 'password', password: 'pw' };

      async function ready() {
        const [host, port] = target.split(':');
        const known = [await fetchHostKey(host, Number(port))];
        const connection = connectionWith(known);
        expect(await open(connection, hostConfig(target, auth))).toEqual({ ok: true });
        return connection;
      }

      it('fails with needs-user while the host key is not trusted', async () => {
        const connection = connectionWith([]);
        const outcome = await open(connection, hostConfig(target, auth));
        expect(outcome).toMatchObject({ ok: false, kind: 'needs-user' });
      });

      it('fails with needs-user when the password is not saved', async () => {
        const [host, port] = target.split(':');
        const connection = connectionWith([await fetchHostKey(host, Number(port))]);
        const outcome = await open(connection, hostConfig(target, { method: 'password' }));
        expect(outcome).toMatchObject({ ok: false, kind: 'needs-user' });
      });

      it('execs without a pty, with exit code, stderr and a cap', async () => {
        const connection = await ready();
        const run = (command: string, maxBytes = 100_000, timeoutMs = 20_000) =>
          ask(connection, { op: 'exec', command, timeoutMs, maxBytes });

        const out = await run('echo hi; echo oops >&2; exit 3');
        expect(out).toMatchObject({ stdout: 'hi\n', stderr: 'oops\n', exitCode: 3 });

        // No pty: stdin is not a terminal.
        const tty = await run('[ -t 0 ] && echo tty || echo no-tty');
        expect(tty.stdout).toBe('no-tty\n');

        const big = await run('yes | head -c 300000', 4_096);
        expect(big.stdout).toHaveLength(4_096);
        expect(big.truncated.stdout).toBe(true);
        expect(big.bytes.stdout).toBe(300_000);
      });

      it('times out a command that sleeps, and reports whether the server stopped it', async () => {
        const connection = await ready();
        const started = Date.now();
        const result = await ask(connection, {
          op: 'exec',
          command: 'sleep 40',
          timeoutMs: 1_000,
          maxBytes: 1_000
        });
        expect(result).toMatchObject({ timedOut: true, exitCode: null });
        expect(Date.now() - started).toBeLessThan(10_000);
        // The connection stays usable.
        const after = await ask(connection, {
          op: 'exec',
          command: 'echo still-here',
          timeoutMs: 10_000,
          maxBytes: 100
        });
        expect(after.stdout).toBe('still-here\n');
        // Whether `sleep` is still running depends on the server honouring the KILL signal request
        // (OpenSSH 7.9+). Reported, not asserted.
        const left = await ask(connection, {
          op: 'exec',
          command: "ps -eo args | grep -c '^sleep 40' || true",
          timeoutMs: 10_000,
          maxBytes: 100
        });
        console.log(
          `[agent.integration] ${target}: "sleep 40" processes left: ${left.stdout.trim()}`
        );
      });

      it('lists, stats and reads files within the caps', async () => {
        const connection = await ready();
        const list = await ask(connection, { op: 'list', path: '/etc', maxEntries: 5 });
        expect(list.entries).toHaveLength(5);
        expect(list.total).toBeGreaterThan(5);
        const names = list.entries.map(e => e.name);
        expect(names).toEqual([...names].sort());

        expect(await ask(connection, { op: 'stat', path: '/etc/os-release' })).toMatchObject({
          exists: true
        });
        expect(await ask(connection, { op: 'stat', path: '/etc/nope-nope' })).toMatchObject({
          exists: false
        });

        const osRelease = await ask(connection, {
          op: 'read',
          path: '/etc/os-release',
          maxBytes: 65_536
        });
        expect(osRelease.content).toMatch(/NAME=/);
        expect(osRelease.truncated).toBe(false);

        // Relative to the login home, and ~ expands.
        const home = await ask(connection, { op: 'stat', path: '~' });
        expect(home).toMatchObject({ exists: true, kind: 'dir' });
      });

      it('reads a /proc file (reported size 0) up to the cap', async () => {
        const connection = await ready();
        const cpu = await ask(connection, { op: 'read', path: '/proc/cpuinfo', maxBytes: 100 });
        expect(cpu.bytesRead).toBe(100);
        expect(cpu.truncated).toBe(true);
      });

      it('refuses a binary, a folder and a device', async () => {
        const connection = await ready();
        const refused = (path: string) =>
          ask(connection, { op: 'read', path, maxBytes: 1_000 }).then(
            () => 'read',
            (e: Error) => e.message.split(':')[0]
          );
        expect(await refused('/bin/ls')).toBe('binary');
        expect(await refused('/etc')).toBe('is-directory');
        expect(await refused('/dev/null')).toBe('special-file');
        expect(await refused('/dev/zero')).toBe('special-file');
      });

      it('takes one monitor sample', async () => {
        const connection = await ready();
        const reading = await ask(connection, { op: 'monitor' });
        expect(reading.unsupported).toBe(false);
        if (reading.unsupported) return;
        expect(reading.info.cpus).toBeGreaterThanOrEqual(1);
        expect(reading.sample.memory.total).toBeGreaterThan(0);
      });
    });
  }
});
