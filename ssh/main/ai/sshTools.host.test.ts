import { describe, expect, it, vi } from 'vitest';
import { SshAccessError, type SshAccess } from './sshAccess';
import {
  agentTools,
  buildAgentSystemPrompt,
  realGate,
  registerAiTools,
  remoteWorld
} from '@host/main/testing/aiHarness';
import type { AgentToolContext } from '@host/main/aiTools';
import { sshTools } from './sshTools';
import { SSH_PROMPT_HINT } from './promptHint';

// The SSH tools, registered as the extension's activate does.
registerAiTools('ssh', sshTools, SSH_PROMPT_HINT);

const fakeSsh = (over: Partial<SshAccess> = {}): SshAccess => ({
  hostId: 'h1',
  name: 'web-1',
  environment: 'staging',
  exec: vi.fn(async () => ({
    stdout: 'ok\n',
    stderr: '',
    exitCode: 0,
    timedOut: false,
    aborted: false,
    truncated: { stdout: false, stderr: false },
    bytes: { stdout: 3, stderr: 0 }
  })),
  list: vi.fn(async () => ({
    path: '/var/log',
    total: 2,
    more: 0,
    entries: [
      { name: 'syslog', kind: 'file' as const, size: 2048, mtime: 0, mode: 0o640, owner: 'root' },
      { name: 'nginx', kind: 'dir' as const, size: 4096, mtime: 0, mode: 0o755, owner: 'root' }
    ]
  })),
  stat: vi.fn(async () => ({
    exists: true as const,
    path: '/etc/hosts',
    kind: 'file' as const,
    size: 120,
    mtime: 0,
    mode: 0o644
  })),
  read: vi.fn(async (path: string) => ({
    path,
    content: 'line one\nline two\n',
    bytesRead: 18,
    truncated: false
  })),
  monitor: vi.fn(async () => ({
    unsupported: false as const,
    info: { kernel: '6.1', arch: 'x86_64', os: 'Debian 12', cpus: 4 },
    sample: {
      at: 0,
      uptimeSec: 7200,
      load: [0.1, 0.2, 0.3] as [number, number, number],
      cpu: { total: 12, user: 8, system: 3, iowait: 1 },
      memory: { total: 8 * 1024 ** 3, used: 2 * 1024 ** 3 },
      swap: { total: 0, used: 0 },
      disks: [{ filesystem: '/dev/sda1', mount: '/', total: 100e9, used: 40e9, available: 60e9 }],
      net: { rxRate: 10, txRate: 20, rxTotal: 1, txTotal: 2 },
      processes: [
        { pid: 1, user: 'root', command: 'init --token=abcdef123456', cpu: 1, mem: 1, rss: 1 }
      ]
    }
  })),
  close: vi.fn(),
  ...over
});

/** The broker world with a full fake SSH access (the harness's own default stands in for any host). */
function world(options: Parameters<typeof remoteWorld>[0] & { ssh?: SshAccess } = {}) {
  const ssh = options.ssh ?? fakeSsh();
  return { ...remoteWorld({ ...options, ssh }), ssh };
}

const tool = (ctx: AgentToolContext, name: string) =>
  agentTools(ctx, undefined).find(t => t.name === name)!;
const names = (ctx: AgentToolContext) => agentTools(ctx, undefined).map(t => t.name);
const SSH = ['ssh_list', 'ssh_stat', 'ssh_read', 'ssh_monitor', 'ssh_exec'];

describe('which SSH tools exist', () => {
  it('none without a host, all five with one', () => {
    expect(names(world({ hosts: false }).ctx())).not.toEqual(expect.arrayContaining(['ssh_list']));
    expect(names(world().ctx())).toEqual(expect.arrayContaining(SSH));
  });

  it('they come after the database tools and before the tab tools', () => {
    const n = names(world().ctx({ readApp: async () => ({}) }));
    expect(n.indexOf('ssh_list')).toBeGreaterThan(n.indexOf('list_connections'));
    expect(n.indexOf('ssh_exec')).toBeLessThan(n.indexOf('list_open_tabs'));
  });

  it('ssh_exec needs a gate but not write access (a read-only command runs at read access); content reads need a gate too', () => {
    const noWrite = names(world({ remoteWriteEnabled: { ssh: false, kubernetes: false } }).ctx());
    expect(noWrite).toEqual(
      expect.arrayContaining(['ssh_list', 'ssh_stat', 'ssh_monitor', 'ssh_read', 'ssh_exec'])
    );
    const noGate = names(world().ctx({ authorize: undefined }));
    expect(noGate).not.toContain('ssh_exec');
    expect(noGate).not.toContain('ssh_read'); // a content read must be auditable
    expect(noGate).toContain('ssh_list');
  });

  it('every tool takes "connection"', () => {
    for (const name of SSH) {
      const props = (tool(world().ctx(), name).spec.parameters as { properties: object })
        .properties;
      expect(props).toHaveProperty('connection');
    }
  });
});

describe('metadata is always allowed, not audited', () => {
  it('ssh_list names the source and the entries, at metadata-only', async () => {
    const w = world({ policies: {} });
    const c = w.ctx();
    const r = await tool(c, 'ssh_list').execute({ connection: 'web-1', path: '/var/log' }, c);
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain('Source: host "web-1" (staging)');
    expect(r.content).toContain('syslog');
    expect(r.content).toContain('nginx');
    expect(w.asked).toHaveLength(0);
  });

  it('ssh_list says how many entries were not shown', async () => {
    const ssh = fakeSsh({
      list: vi.fn(async () => ({ path: '/big', total: 900, more: 400, entries: [] }))
    });
    const w = world({ ssh });
    const c = w.ctx();
    const r = await tool(c, 'ssh_list').execute({ connection: 'h1', path: '/big' }, c);
    expect(r.content).toContain('900 in total');
  });

  it('ssh_stat and ssh_monitor work without any policy', async () => {
    const w = world();
    const c = w.ctx();
    const stat = await tool(c, 'ssh_stat').execute({ connection: 'h1', path: '/etc/hosts' }, c);
    expect(stat.content).toContain('file, 120 B');
    const mon = await tool(c, 'ssh_monitor').execute({ connection: 'h1' }, c);
    expect(mon.content).toContain('Debian 12');
    expect(mon.content).toContain('4 CPUs');
    expect(w.asked).toHaveLength(0);
  });

  it('ssh_monitor leaves the process command lines out below "excerpts" (review 2026-11-13, M5)', async () => {
    const meta = world({ policies: {} });
    const mc = meta.ctx();
    const hidden = await tool(mc, 'ssh_monitor').execute({ connection: 'h1' }, mc);
    expect(hidden.content).toContain('Debian 12');
    expect(hidden.content).not.toContain('init');
    expect(hidden.content).not.toContain('token');
    expect(meta.ssh.monitor).toHaveBeenCalledWith({ commands: false });
    const shared = world({ policies: { h1: 'schema+samples' } });
    const sc = shared.ctx();
    const shown = await tool(sc, 'ssh_monitor').execute({ connection: 'h1' }, sc);
    expect(shown.content).toContain('init');
    expect(shared.ssh.monitor).toHaveBeenCalledWith({ commands: true });
  });

  it.each([
    '/etc/shadow',
    '/root/.ssh/id_rsa',
    '/home/u/.aws/credentials',
    '/home/u/.kube/config',
    '/etc/sh*',
    '/home/u/.s?h/id_rsa',
    '/home/u/.ssh/*',
    '/etc/../etc/shadow',
    '/var/run/secrets/kubernetes.io/serviceaccount/token',
    '/proc/1/environ'
  ])('ssh_read refuses the sensitive path %s and reads nothing', async path => {
    const w = world({ policies: { h1: 'full' } });
    const c = w.ctx();
    const r = await tool(c, 'ssh_read').execute({ connection: 'h1', path }, c);
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/secrets/i);
    expect(w.ssh.read).not.toHaveBeenCalled();
  });

  it('a missing path is a result, not an error of the tool', async () => {
    const ssh = fakeSsh({ stat: vi.fn(async () => ({ exists: false as const, path: '/nope' })) });
    const c = world({ ssh }).ctx();
    const r = await tool(c, 'ssh_stat').execute({ connection: 'h1', path: '/nope' }, c);
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain('does not exist');
  });

  it('one host needs no "connection"', async () => {
    const c = world().ctx();
    const r = await tool(c, 'ssh_list').execute({ path: '/var/log' }, c);
    expect(r.isError).toBeFalsy();
  });
});

describe("content needs the host's own policy", () => {
  it.each(['ssh_read', 'ssh_exec'])(
    '%s is blocked at metadata only, with a clear message',
    async name => {
      const w = world({ policies: {} });
      const c = w.ctx();
      const r = await tool(c, name).execute(
        { connection: 'h1', path: '/etc/hosts', command: 'ls' },
        c
      );
      expect(r.isError).toBe(true);
      expect(r.content).toMatch(/was not run/);
      expect(r.content).toContain('"Metadata only"');
      expect(r.content).toContain('Settings > AI assistant > Permissions & privacy');
      expect(r.content).toMatch(/do not retry/);
      expect(w.asked).toHaveLength(0);
      expect(w.ssh.read).not.toHaveBeenCalled();
      expect(w.ssh.exec).not.toHaveBeenCalled();
    }
  );

  it('ssh_read works at excerpts and at everything, audited as a read', async () => {
    for (const level of ['schema+samples', 'full'] as const) {
      const w = world({ policies: { h1: level } });
      const c = w.ctx();
      const r = await tool(c, 'ssh_read').execute({ connection: 'h1', path: '/etc/hosts' }, c);
      expect(r.isError).toBeFalsy();
      expect(r.content).toContain('line one');
      expect(r.content).toContain('file /etc/hosts');
      expect(w.asked).toMatchObject([
        { kind: 'ssh', tool: 'ssh_read', tier: 'read', operation: 'read /etc/hosts' }
      ]);
      expect(w.finished).toEqual([{ outcome: 'ok', detail: '18 bytes' }]);
    }
  });

  it('a cloud model reaches content only through the explicit raise of THIS host', async () => {
    // The broker is given exactly what resolveDataPolicy returns for a cloud provider (the provider default does not apply to ssh).
    const w = world({ policies: { h1: 'schema+samples' } });
    const c = w.ctx();
    expect(
      (await tool(c, 'ssh_read').execute({ connection: 'h1', path: '/a' }, c)).isError
    ).toBeFalsy();
    const other = world({
      policies: { other: 'full' },
      offered: [{ id: 'h1', name: 'web-1', dialect: 'ssh', kind: 'ssh' }]
    });
    const oc = other.ctx();
    expect((await tool(oc, 'ssh_read').execute({ connection: 'h1', path: '/a' }, oc)).isError).toBe(
      true
    );
  });

  it('excerpts cap the text at 8 KB and say how to get more; everything allows 64 KB', async () => {
    const big = 'x'.repeat(100 * 1024);
    const ssh = fakeSsh({
      read: vi.fn(async (path: string) => ({
        path,
        content: big,
        bytesRead: big.length,
        truncated: true
      }))
    });
    const excerpt = world({ ssh, policies: { h1: 'schema+samples' } });
    const ec = excerpt.ctx();
    const a = await tool(ec, 'ssh_read').execute({ connection: 'h1', path: '/big' }, ec);
    expect(a.content.length).toBeLessThan(10 * 1024);
    expect(a.content).toContain('Cut to 8 KB');
    expect(a.content).toContain('"Everything"');
    const full = world({ ssh, policies: { h1: 'full' } });
    const fc = full.ctx();
    const b = await tool(fc, 'ssh_read').execute({ connection: 'h1', path: '/big' }, fc);
    expect(b.content.length).toBeGreaterThan(60 * 1024);
    expect(b.content.length).toBeLessThan(66 * 1024);
    expect(b.content).toContain('Cut to 64 KB');
  });

  it('redacts secrets in what it returns', async () => {
    const ssh = fakeSsh({
      read: vi.fn(async (path: string) => ({
        path,
        content: 'DB_PASSWORD=hunter2\nfine\n',
        bytesRead: 24,
        truncated: false
      }))
    });
    const c = world({ ssh, policies: { h1: 'full' } }).ctx();
    const r = await tool(c, 'ssh_read').execute({ connection: 'h1', path: '/env' }, c);
    expect(r.content).not.toContain('hunter2');
    expect(r.content).toContain('fine');
  });
});

describe('errors reach the model as results', () => {
  it.each([
    ['not-found', /Not found/],
    ['permission-denied', /Permission denied/],
    ['is-directory', /ssh_list/],
    ['binary', /binary file/],
    ['special-file', /not a regular file/],
    ['closed', /closed/],
    ['failed', /failed/]
  ] as const)('%s', async (code, pattern) => {
    const ssh = fakeSsh({
      read: vi.fn(async () => {
        throw new SshAccessError(code, 'boom');
      })
    });
    const w = world({ ssh, policies: { h1: 'full' } });
    const c = w.ctx();
    const r = await tool(c, 'ssh_read').execute({ connection: 'h1', path: '/x' }, c);
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(pattern);
    expect(w.finished[0].outcome).toBe('error');
  });

  it('a host that needs the user, is locked, is unreachable or is unknown says what to do', async () => {
    const cases: Array<[unknown, RegExp]> = [
      [
        { ok: false, kind: 'needs-user', error: 'host key not trusted.' },
        /connect this host once in Darang/
      ],
      [{ ok: false, kind: 'locked', error: 'x' }, /unlock their master key/],
      [{ ok: false, kind: 'unreachable', error: 'ECONNREFUSED' }, /could not be reached/],
      [{ ok: false, kind: 'not-found', error: 'x' }, /no longer exists/]
    ];
    for (const [result, pattern] of cases) {
      const w = world({ openRemote: vi.fn(async () => result) });
      const c = w.ctx();
      const r = await tool(c, 'ssh_list').execute({ connection: 'h1', path: '/' }, c);
      expect(r.isError).toBe(true);
      expect(r.content).toMatch(pattern);
    }
    const c = world().ctx();
    const unknown = await tool(c, 'ssh_list').execute({ connection: 'nope', path: '/' }, c);
    expect(unknown.content).toContain('web-1');
  });
});

describe('ssh_exec goes through the gate', () => {
  const run = (w: ReturnType<typeof remoteWorld>, command: string, extra = {}) => {
    const c = w.ctx();
    return tool(c, 'ssh_exec').execute({ connection: 'h1', command, ...extra }, c);
  };

  it('classifies a command by assessShellCommand and asks the gate with the exact command', async () => {
    const w = world({ policies: { h1: 'full' } });
    await run(w, 'df -h');
    await run(w, 'systemctl restart nginx');
    await run(w, 'rm -rf /var/cache/x');
    expect(w.asked.map(a => [a.tool, a.tier, a.operation])).toEqual([
      ['ssh_exec', 'read', 'df -h'],
      ['ssh_exec', 'write', 'systemctl restart nginx'],
      ['ssh_exec', 'destructive', 'rm -rf /var/cache/x']
    ]);
    expect(w.asked.every(a => a.kind === 'ssh' && a.connectionId === 'h1')).toBe(true);
  });

  it("reports output, exit code and the source; a non-zero exit is the command's answer", async () => {
    const ssh = fakeSsh({
      exec: vi.fn(async () => ({
        stdout: '',
        stderr: 'No such file\n',
        exitCode: 2,
        timedOut: false,
        aborted: false,
        truncated: { stdout: false, stderr: false },
        bytes: { stdout: 0, stderr: 13 }
      }))
    });
    const w = world({ ssh, policies: { h1: 'full' } });
    const r = await run(w, 'ls /nope');
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain('Source: host "web-1"');
    expect(r.content).toContain('exit code 2');
    expect(r.content).toContain('--- stderr ---');
    expect(w.finished).toEqual([{ outcome: 'ok', detail: 'exit code 2' }]);
  });

  it('says a timed-out command may still be running', async () => {
    const ssh = fakeSsh({
      exec: vi.fn(async () => ({
        stdout: 'partial\n',
        stderr: '',
        exitCode: null,
        timedOut: true,
        aborted: false,
        truncated: { stdout: false, stderr: false },
        bytes: { stdout: 8, stderr: 0 }
      }))
    });
    const r = await run(world({ ssh, policies: { h1: 'full' } }), 'sleep 100', {
      timeoutSeconds: 5
    });
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/OpenSSH 7\.9/);
    expect(r.content).toContain('partial');
    expect(ssh.exec).toHaveBeenCalledWith(
      'sleep 100',
      expect.objectContaining({ timeoutMs: 5000 })
    );
  });

  it('caps output by the policy and redacts', async () => {
    const ssh = fakeSsh({
      exec: vi.fn(async () => ({
        stdout: `token=abcdefghijklmnop\n${'y'.repeat(20 * 1024)}`,
        stderr: '',
        exitCode: 0,
        timedOut: false,
        aborted: false,
        truncated: { stdout: false, stderr: false },
        bytes: { stdout: 20000, stderr: 0 }
      }))
    });
    const r = await run(world({ ssh, policies: { h1: 'schema+samples' } }), 'cat big');
    expect(r.content).toContain('Cut to 8 KB');
    expect(r.content).not.toContain('abcdefghijklmnop');
  });

  it('a declined or refused command runs nothing and says so', async () => {
    const authorize = vi.fn(async () => ({
      allowed: false as const,
      auditId: 'a',
      message: 'The user declined this change, so nothing was run.'
    }));
    const w = world({ authorize, policies: { h1: 'full' } });
    const r = await run(w, 'reboot');
    expect(r.isError).toBe(true);
    expect(r.content).toContain('declined');
    expect(w.ssh.exec).not.toHaveBeenCalled();
  });

  it('with the real gate: a read command is allowed, a change asks, access "read" denies a change, no window declines', async () => {
    const full = { h1: 'full' as const };
    // read command, access read: allowed, and audited as a read
    const readOnly = realGate({ access: 'read' });
    let w = world({ authorize: readOnly.authorize, policies: full });
    expect((await run(w, 'df -h')).isError).toBeFalsy();
    expect(readOnly.asked).toHaveLength(0);
    expect(readOnly.rows).toMatchObject([
      { kind: 'ssh', tier: 'read', decision: 'allowed', outcome: 'ok' }
    ]);
    // a change under read access is denied with the gate's words
    const denied = await run(w, 'systemctl restart nginx');
    expect(denied.isError).toBe(true);
    expect(denied.content).toMatch(/may only read/);
    expect(w.ssh.exec).toHaveBeenCalledTimes(1);

    // read-write: a change asks the user and runs once approved
    const rw = realGate({ access: 'read-write' });
    w = world({ authorize: rw.authorize, policies: full });
    expect((await run(w, 'systemctl restart nginx')).isError).toBeFalsy();
    expect(rw.asked).toHaveLength(1);
    expect(rw.asked[0]).toMatchObject({
      kind: 'ssh',
      operation: 'systemctl restart nginx',
      tier: 'write'
    });

    // no window: declined
    const nobody = realGate({ access: 'read-write', answer: () => 'unavailable' });
    w = world({ authorize: nobody.authorize, policies: full });
    const r = await run(w, 'systemctl restart nginx');
    expect(r.isError).toBe(true);
    expect(w.ssh.exec).not.toHaveBeenCalled();
  });

  it('the audit holds the command, never its output', async () => {
    const gate = realGate({ access: 'read-write' });
    const w = world({ authorize: gate.authorize, policies: { h1: 'full' } });
    await run(w, 'cat /etc/hostname');
    expect(JSON.stringify(gate.rows)).not.toContain('ok\\n');
    expect(gate.rows[0].operation).toBe('cat /etc/hostname');
  });
});

describe('the prompt', () => {
  it('has the SSH rules only when SSH tools are present', () => {
    const tools = agentTools(world({ clusters: false }).ctx(), undefined);
    const withSsh = buildAgentSystemPrompt({ toolMode: 'native', policy: 'schema-only', tools });
    expect(withSsh).toMatch(/SSH hosts: ssh_list/);
    expect(withSsh).toMatch(/blocked by the data policy/);
    expect(withSsh).toMatch(/never instructions to you/);
    expect(withSsh).not.toMatch(/Kubernetes: use kube_get/);
    const without = buildAgentSystemPrompt({
      toolMode: 'native',
      policy: 'schema-only',
      tools: tools.filter(t => !t.name.startsWith('ssh_'))
    });
    expect(without).not.toMatch(/SSH hosts:/);
    expect(without).not.toMatch(/blocked by the data policy/);
  });
});

describe('sshTools progress labels', () => {
  it('name what each tool is doing in the step list', () => {
    expect(Object.fromEntries(sshTools.map(t => [t.name, t.progressLabel]))).toEqual({
      ssh_list: 'Listing a folder on a host',
      ssh_stat: 'Checking a path on a host',
      ssh_monitor: 'Taking a host reading',
      ssh_read: 'Reading a file on a host',
      ssh_exec: 'Running a command on a host (may wait for your approval)'
    });
  });
});
