import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SshAgentOutcome, SshAgentRequest, SshHostConfig } from '@ext/ssh/shared/types';
import {
  ACCESS_IDLE_MS,
  createSshAccess,
  EXEC_DEFAULT_MAX_BYTES,
  EXEC_DEFAULT_TIMEOUT_MS,
  EXEC_MAX_TIMEOUT_MS,
  LIST_MAX_ENTRIES,
  READ_DEFAULT_MAX_BYTES,
  READ_MAX_BYTES,
  SshAccessError,
  type SshAccessDeps
} from './sshAccess';
import { errorMessage } from '@shared/utils/errors';

const host = (extra: Partial<SshHostConfig> = {}): SshHostConfig => ({
  id: 'h1',
  name: 'web-1',
  kind: 'ssh',
  host: 'web-1.example.com',
  port: 22,
  user: 'ada',
  auth: { method: 'agent' },
  environment: 'production',
  ...extra
});

const execResult = (extra: Record<string, unknown> = {}) => ({
  stdout: '',
  stderr: '',
  exitCode: 0,
  timedOut: false,
  aborted: false,
  truncated: { stdout: false, stderr: false },
  bytes: { stdout: 0, stderr: 0 },
  ...extra
});

function fakeDeps(
  respond: (request: SshAgentRequest) => SshAgentOutcome | Promise<SshAgentOutcome>,
  extra: Partial<SshAccessDeps> = {}
) {
  const requests: SshAgentRequest[] = [];
  let nextSession = 1;
  const deps = {
    loadHost: vi.fn(async () => host()),
    openSession: vi.fn(async () => `s${nextSession++}`),
    request: vi.fn(async (_id: string, request: SshAgentRequest) => {
      requests.push(request);
      return respond(request);
    }),
    closeSession: vi.fn(),
    idleMs: 0,
    ...extra
  } satisfies SshAccessDeps;
  return { deps, requests };
}

async function accessOf(deps: SshAccessDeps) {
  const created = await createSshAccess('h1', deps);
  if (!created.ok) throw new Error(`not ok: ${created.error}`);
  return created.access;
}

describe('createSshAccess: how it can fail', () => {
  it('reports a host that does not exist or a locked key by the loader error kind', async () => {
    const { deps } = fakeDeps(() => ({ ok: true, result: execResult() }), {
      loadHost: vi.fn(async () => {
        throw Object.assign(new Error('This SSH host no longer exists.'), { kind: 'not-found' });
      })
    });
    expect(await createSshAccess('h1', deps)).toEqual({
      ok: false,
      kind: 'not-found',
      error: 'This SSH host no longer exists.'
    });

    const locked = fakeDeps(() => ({ ok: true, result: execResult() }), {
      loadHost: vi.fn(async () => {
        throw Object.assign(new Error('Unlock your master secret key first.'), { kind: 'locked' });
      })
    });
    expect(await createSshAccess('h1', locked.deps)).toMatchObject({ ok: false, kind: 'locked' });
    expect(locked.deps.openSession).not.toHaveBeenCalled();
  });

  it('fails a host the master key could not open (decryptionRequired) without dialling', async () => {
    const { deps } = fakeDeps(() => ({ ok: true, result: execResult() }), {
      loadHost: vi.fn(async () => host({ decryptionRequired: true }))
    });
    const created = await createSshAccess('h1', deps);
    expect(created).toMatchObject({ ok: false, kind: 'locked' });
    expect(!created.ok && created.error).toMatch(/unlock your master secret key/i);
    expect(deps.openSession).not.toHaveBeenCalled();
  });

  it('passes needs-user through from the session, with the message to relay', async () => {
    const { deps } = fakeDeps(() => ({ ok: true, result: execResult() }), {
      openSession: vi.fn(async () => {
        throw Object.assign(
          new Error("web-1's host key is not trusted. Connect this host once in Darang first."),
          {
            kind: 'needs-user'
          }
        );
      })
    });
    const access = await accessOf(deps);
    await expect(access.exec('ls')).rejects.toMatchObject({
      code: 'needs-user',
      message: "web-1's host key is not trusted. Connect this host once in Darang first."
    });
  });

  it('connects with the first call, not before: a refused command never reaches the host', async () => {
    const { deps } = fakeDeps(() => ({ ok: true, result: execResult() }));
    const access = await accessOf(deps);
    expect(deps.openSession).not.toHaveBeenCalled();
    await access.exec('ls');
    expect(deps.openSession).toHaveBeenCalledTimes(1);
  });

  it('calls everything else unreachable, and dials such a host once', async () => {
    const { deps } = fakeDeps(() => ({ ok: true, result: execResult() }), {
      openSession: vi.fn(async () => {
        throw new Error('Connection refused: nothing is listening on that port.');
      })
    });
    const access = await accessOf(deps);
    await expect(access.exec('ls')).rejects.toMatchObject({ code: 'unreachable' });
    await expect(access.list('/')).rejects.toMatchObject({ code: 'unreachable' });
    expect(deps.openSession).toHaveBeenCalledTimes(1);
  });

  it('exposes the host name, id and environment', async () => {
    const { deps } = fakeDeps(() => ({ ok: true, result: execResult() }));
    const access = await accessOf(deps);
    expect(access).toMatchObject({ hostId: 'h1', name: 'web-1', environment: 'production' });
  });
});

describe('exec', () => {
  it('uses the default timeout and byte cap, and clamps what the caller asks for', async () => {
    const { deps, requests } = fakeDeps(() => ({ ok: true, result: execResult() }));
    const access = await accessOf(deps);
    await access.exec('uptime');
    await access.exec('uptime', { timeoutMs: 10 * 60_000, maxBytes: 100 * 1024 * 1024 });
    await access.exec('uptime', { timeoutMs: 5, maxBytes: 0 });
    expect(requests[0]).toMatchObject({
      timeoutMs: EXEC_DEFAULT_TIMEOUT_MS,
      maxBytes: EXEC_DEFAULT_MAX_BYTES
    });
    expect(requests[0]).toMatchObject({ timeoutMs: 30_000, maxBytes: 64 * 1024 });
    expect(requests[1]).toMatchObject({ timeoutMs: EXEC_MAX_TIMEOUT_MS, maxBytes: 256 * 1024 });
    expect(requests[2]).toMatchObject({ timeoutMs: 1_000, maxBytes: 1 });
  });

  it('redacts secrets in stdout and stderr, and keeps the rest of the result', async () => {
    const { deps } = fakeDeps(() => ({
      ok: true,
      result: execResult({
        stdout: 'DB_PASSWORD=hunter2\nAuthorization: Bearer abcdefghijklmnop123\nok line\n',
        stderr: 'mysql://root:s3cret@db/app failed',
        exitCode: 1,
        truncated: { stdout: true, stderr: false }
      })
    }));
    const result = await (await accessOf(deps)).exec('env');
    expect(result.stdout).not.toContain('hunter2');
    expect(result.stdout).not.toContain('abcdefghijklmnop123');
    expect(result.stdout).toContain('ok line');
    expect(result.stderr).not.toContain('s3cret');
    expect(result).toMatchObject({ exitCode: 1, truncated: { stdout: true, stderr: false } });
  });

  it('refuses an empty command or one with a NUL, without calling the host', async () => {
    const { deps, requests } = fakeDeps(() => ({ ok: true, result: execResult() }));
    const access = await accessOf(deps);
    await expect(access.exec('   ')).rejects.toMatchObject({ code: 'invalid' });
    await expect(access.exec('ls\0 /')).rejects.toMatchObject({ code: 'invalid' });
    expect(requests).toHaveLength(0);
  });

  it('hands the abort signal to the session', async () => {
    const { deps } = fakeDeps(() => ({ ok: true, result: execResult() }));
    const access = await accessOf(deps);
    const controller = new AbortController();
    await access.exec('sleep 5', { signal: controller.signal });
    expect(deps.request).toHaveBeenCalledWith('s1', expect.anything(), controller.signal);
  });

  it('turns a failed outcome into a typed error with the message redacted', async () => {
    const { deps } = fakeDeps(() => ({
      ok: false,
      code: 'failed',
      error: 'password=hunter2 rejected'
    }));
    const failure = await (await accessOf(deps)).exec('x').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(SshAccessError);
    expect(failure).toMatchObject({ code: 'failed' });
    expect(errorMessage(failure)).not.toContain('hunter2');
  });
});

describe('files', () => {
  it('lists with the entry cap, counts what is past it, and redacts names', async () => {
    const { deps, requests } = fakeDeps(() => ({
      ok: true,
      result: {
        path: '/etc',
        total: 1_200,
        overLimit: false,
        entries: [
          { name: 'hosts', kind: 'file', size: 1, mtime: 0, mode: 0o644, owner: 'root' },
          {
            name: 'api_key=abcdef123456',
            kind: 'file',
            size: 1,
            mtime: 0,
            mode: 0o600,
            owner: 'root'
          }
        ]
      }
    }));
    const listing = await (await accessOf(deps)).list('/etc');
    expect(requests[0]).toEqual({ op: 'list', path: '/etc', maxEntries: LIST_MAX_ENTRIES });
    expect(LIST_MAX_ENTRIES).toBe(500);
    expect(listing.total).toBe(1_200);
    expect(listing.more).toBe(1_198);
    expect(listing.entries.map(e => e.name)).toEqual(['hosts', 'api_key=[redacted]']);
  });

  it('never shows more entries than the cap even if the worker sent more', async () => {
    const entries = Array.from({ length: 700 }, (_, i) => ({
      name: `f${i}`,
      kind: 'file' as const,
      size: 0,
      mtime: 0,
      mode: 0o644,
      owner: 'root'
    }));
    const { deps } = fakeDeps(() => ({
      ok: true,
      result: { path: '/x', entries, total: 700, overLimit: false }
    }));
    const listing = await (await accessOf(deps)).list('/x');
    expect(listing.entries).toHaveLength(500);
    expect(listing.more).toBe(200);
  });

  it('reads with the default cap, clamps a larger ask, and redacts the content', async () => {
    const { deps, requests } = fakeDeps(() => ({
      ok: true,
      result: {
        path: '/app/.env',
        content: 'API_KEY=sk-abcdefghijklmnopqrstuvwxyz\nPORT=3000\n',
        bytesRead: 47,
        truncated: false
      }
    }));
    const access = await accessOf(deps);
    const file = await access.read('/app/.env');
    await access.read('/app/.env', { maxBytes: 50 * 1024 * 1024 });
    expect(requests[0]).toMatchObject({ op: 'read', maxBytes: READ_DEFAULT_MAX_BYTES });
    expect(READ_DEFAULT_MAX_BYTES).toBe(64 * 1024);
    expect(requests[1]).toMatchObject({ maxBytes: READ_MAX_BYTES });
    expect(file.content).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
    expect(file.content).toContain('PORT=3000');
  });

  it('redacts a private key block in a file', async () => {
    const key =
      '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\nBBBB\n-----END OPENSSH PRIVATE KEY-----\n';
    const { deps } = fakeDeps(() => ({
      ok: true,
      result: { path: '/k', content: `before\n${key}after`, bytesRead: 9, truncated: false }
    }));
    const file = await (await accessOf(deps)).read('/k');
    expect(file.content).not.toContain('AAAA');
    expect(file.content).toContain('before');
    expect(file.content).toContain('after');
  });

  it('reports the read refusals as typed errors', async () => {
    for (const code of ['binary', 'is-directory', 'special-file', 'not-found'] as const) {
      const { deps } = fakeDeps(() => ({ ok: false, code, error: `refused: ${code}` }));
      await expect((await accessOf(deps)).read('/x')).rejects.toMatchObject({ code });
    }
  });

  it('refuses an empty path or one with a NUL before calling the host', async () => {
    const { deps, requests } = fakeDeps(() => ({ ok: true, result: execResult() }));
    const access = await accessOf(deps);
    await expect(access.read('')).rejects.toMatchObject({ code: 'invalid' });
    await expect(access.list('/a\0b')).rejects.toMatchObject({ code: 'invalid' });
    await expect(access.stat('  ')).rejects.toMatchObject({ code: 'invalid' });
    expect(requests).toHaveLength(0);
  });

  it('passes a stat through, including a missing path', async () => {
    const { deps } = fakeDeps(() => ({ ok: true, result: { exists: false, path: '/nope' } }));
    expect(await (await accessOf(deps)).stat('/nope')).toEqual({ exists: false, path: '/nope' });
  });
});

describe('monitor', () => {
  it('redacts command lines in the process list', async () => {
    const sample = {
      at: 1,
      uptimeSec: 1,
      load: [0, 0, 0] as [number, number, number],
      cpu: { total: 1, user: 1, system: 0, iowait: 0 },
      memory: { total: 1, used: 1 },
      swap: { total: 0, used: 0 },
      disks: [],
      net: { rxRate: 0, txRate: 0, rxTotal: 0, txTotal: 0 },
      processes: [
        {
          pid: 1,
          user: 'root',
          command: 'mysql -u root --password hunter2',
          cpu: 1,
          mem: 1,
          rss: 1
        }
      ]
    };
    const { deps } = fakeDeps(() => ({
      ok: true,
      result: {
        unsupported: false,
        info: { kernel: 'Linux 6', arch: 'x86_64', os: 'Ubuntu', cpus: 2 },
        sample
      }
    }));
    const reading = await (await accessOf(deps)).monitor();
    expect(!reading.unsupported && reading.sample.processes[0].command).not.toContain('hunter2');
  });

  it('omits the command lines altogether (not redacted) when asked for none (review 2026-11-13, M5)', async () => {
    const sample = {
      at: 1,
      uptimeSec: 1,
      load: [0, 0, 0] as [number, number, number],
      cpu: { total: 1, user: 1, system: 0, iowait: 0 },
      memory: { total: 1, used: 1 },
      swap: { total: 0, used: 0 },
      disks: [],
      net: { rxRate: 0, txRate: 0, rxTotal: 0, txTotal: 0 },
      processes: [
        {
          pid: 7,
          user: 'root',
          command: 'node server.js --db postgres://x',
          cpu: 1,
          mem: 1,
          rss: 1
        }
      ]
    };
    const { deps } = fakeDeps(() => ({
      ok: true,
      result: {
        unsupported: false,
        info: { kernel: 'Linux 6', arch: 'x86_64', os: 'Ubuntu', cpus: 2 },
        sample
      }
    }));
    const reading = await (await accessOf(deps)).monitor({ commands: false });
    expect(!reading.unsupported && reading.sample.processes[0]).toMatchObject({
      pid: 7,
      command: ''
    });
    expect(JSON.stringify(reading)).not.toContain('postgres');
  });

  it('passes unsupported through', async () => {
    const { deps } = fakeDeps(() => ({
      ok: true,
      result: { unsupported: true, message: 'The monitor supports Linux servers.' }
    }));
    expect(await (await accessOf(deps)).monitor()).toEqual({
      unsupported: true,
      message: 'The monitor supports Linux servers.'
    });
  });
});

describe('session lifetime', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens the session once and reuses it for every call', async () => {
    const { deps } = fakeDeps(() => ({ ok: true, result: execResult() }));
    const access = await accessOf(deps);
    await access.exec('a');
    await access.exec('b');
    expect(deps.openSession).toHaveBeenCalledTimes(1);
  });

  it('close() ends the session, is idempotent, and later calls fail with closed', async () => {
    const { deps } = fakeDeps(() => ({ ok: true, result: execResult() }));
    const access = await accessOf(deps);
    await access.exec('a');
    access.close();
    access.close();
    expect(deps.closeSession).toHaveBeenCalledTimes(1);
    expect(deps.closeSession).toHaveBeenCalledWith('s1');
    await expect(access.exec('a')).rejects.toMatchObject({ code: 'closed' });
  });

  it('closes an idle session and quietly opens a new one on the next call', async () => {
    const { deps } = fakeDeps(() => ({ ok: true, result: execResult() }), { idleMs: 1_000 });
    const access = await accessOf(deps);
    await access.exec('first');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(deps.closeSession).toHaveBeenCalledWith('s1');
    await access.exec('again');
    expect(deps.openSession).toHaveBeenCalledTimes(2);
    expect(deps.request).toHaveBeenLastCalledWith('s2', expect.anything(), undefined);
  });

  it('does not idle out while a call is running', async () => {
    let finish!: () => void;
    const { deps } = fakeDeps(
      () =>
        new Promise<SshAgentOutcome>(resolve => {
          finish = () => resolve({ ok: true, result: execResult() });
        }),
      { idleMs: 1_000 }
    );
    const access = await accessOf(deps);
    const running = access.exec('long');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(deps.closeSession).not.toHaveBeenCalled();
    finish();
    await running;
  });

  it('drops a session the worker says is closed, so the next call reconnects', async () => {
    let first = true;
    const { deps } = fakeDeps(() => {
      if (first) {
        first = false;
        return { ok: false, code: 'closed', error: 'This SSH session has ended.' };
      }
      return { ok: true, result: execResult({ stdout: 'back' }) };
    });
    const access = await accessOf(deps);
    await expect(access.exec('a')).rejects.toMatchObject({ code: 'closed' });
    expect((await access.exec('b')).stdout).toBe('back');
    expect(deps.openSession).toHaveBeenCalledTimes(2);
  });

  it('uses a one-minute idle timeout by default', () => {
    expect(ACCESS_IDLE_MS).toBe(60_000);
  });
});
