import { describe, it, expect, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnSync, type SpawnOptions } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  mkdirSync,
  readdirSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import {
  KubectlRunner,
  checkKubectl,
  defaultManagedRoot,
  findKubectl,
  isInUserProfile,
  setManagedKubectlRoot,
  splitCommandLine,
  sweepStaleKubeconfigs,
  writePrivateKubeconfig
} from './kubectl';

describe('splitCommandLine', () => {
  it('splits on spaces and keeps quoted text together', () => {
    expect(splitCommandLine('get pods -n "my ns" -l \'app=web db\'')).toEqual([
      'get',
      'pods',
      '-n',
      'my ns',
      '-l',
      'app=web db'
    ]);
    expect(splitCommandLine('  get   pods  ')).toEqual(['get', 'pods']);
    expect(splitCommandLine('get "" x')).toEqual(['get', '', 'x']);
    expect(splitCommandLine('a\\ b "c \\"d\\""')).toEqual(['a b', 'c "d"']);
  });

  it('does not interpret pipes, redirects, variables or substitution', () => {
    expect(splitCommandLine('get pods | grep x > out; echo $HOME $(id) `id`')).toEqual([
      'get',
      'pods',
      '|',
      'grep',
      'x',
      '>',
      'out;',
      'echo',
      '$HOME',
      '$(id)',
      '`id`'
    ]);
  });

  it('keeps the backslashes of a Windows path, and lets one escape only a quote there (UAT W-1)', () => {
    expect(splitCommandLine('apply -f C:\\Users\\x\\a.yaml', true)).toEqual([
      'apply',
      '-f',
      'C:\\Users\\x\\a.yaml'
    ]);
    expect(splitCommandLine('apply -f "C:\\My Files\\a.yaml"', true)).toEqual([
      'apply',
      '-f',
      'C:\\My Files\\a.yaml'
    ]);
    expect(splitCommandLine('echo "say \\"hi\\""', true)).toEqual(['echo', 'say "hi"']);
    // The C runtime's rule for a run of backslashes before a quote: a trailing one in a quoted path is the path's own (review).
    expect(splitCommandLine('apply -k "C:\\manifests\\\\"', true)).toEqual([
      'apply',
      '-k',
      'C:\\manifests\\'
    ]);
    expect(splitCommandLine('a "x\\\\\\"y" z', true)).toEqual(['a', 'x\\"y', 'z']);
    // Elsewhere a backslash still escapes.
    expect(splitCommandLine('a\\ b', false)).toEqual(['a b']);
  });

  it('refuses an open quote and a command that is too long', () => {
    expect(() => splitCommandLine('get "pods')).toThrow(/quote/);
    expect(() => splitCommandLine('a '.repeat(65))).toThrow(/too long/);
    expect(() => splitCommandLine('x'.repeat(8193))).toThrow(/too long/);
  });
});

describe('checkKubectl', () => {
  const any = { readOnly: false };
  const ro = { readOnly: true };

  it('takes kubectl’s own verbs, with or without the word kubectl', () => {
    expect(checkKubectl(['get', 'pods'], any)).toEqual(['get', 'pods']);
    expect(checkKubectl(['kubectl', 'get', 'pods'], any)).toEqual(['get', 'pods']);
    expect(checkKubectl(['-n', 'shop', 'get', 'pods'], any)).toEqual(['-n', 'shop', 'get', 'pods']);
    expect(
      checkKubectl(['--namespace=shop', 'rollout', 'restart', 'deploy/web'], any)
    ).toBeTruthy();
  });

  it('refuses what is not a verb, so a plugin on PATH never runs', () => {
    expect(() => checkKubectl(['evil', 'pods'], any)).toThrow(/not a kubectl command/);
    expect(() => checkKubectl(['kubectl-evil'], any)).toThrow(/not a kubectl command/);
    expect(() => checkKubectl([], any)).toThrow(/Type a kubectl command/);
    expect(() => checkKubectl(['-n', 'shop'], any)).toThrow(/Type a kubectl command/);
  });

  it('never prints or edits the kubeconfig', () => {
    expect(() => checkKubectl(['config', 'view', '--raw'], any)).toThrow(
      /not (available|allowed) here/
    );
    expect(() => checkKubectl(['config'], ro)).toThrow(/not available here/);
    expect(() => checkKubectl(['plugin', 'list'], any)).toThrow(/not available here/);
  });

  it('sends what needs a terminal or a port elsewhere', () => {
    for (const verb of ['exec', 'attach', 'edit', 'port-forward', 'proxy', 'cp', 'debug']) {
      expect(() => checkKubectl([verb, 'x'], any), verb).toThrow(/Shell tab|Forwards/);
    }
    expect(() => checkKubectl(['run', 'x', '--image=y', '-it'], any)).toThrow(/Shell tab/);
    expect(() => checkKubectl(['run', 'x', '--image=y', '--stdin'], any)).toThrow(/Shell tab/);
    expect(() => checkKubectl(['-it', 'run', 'x', '--image=y'], any)).toThrow(/Shell tab/);
    expect(checkKubectl(['run', 'x', '--image=y'], any)).toBeTruthy();
  });

  it('refuses flags that change who or where kubectl talks to', () => {
    for (const flag of [
      '--kubeconfig=/etc/x',
      '--server=https://evil',
      '-s',
      '--token=abc',
      '--as=admin',
      '--context=prod',
      '--client-key=/k',
      '--insecure-skip-tls-verify',
      '--username=u'
    ]) {
      expect(() => checkKubectl(['get', 'pods', flag], any), flag).toThrow(/not allowed here/);
      expect(() => checkKubectl([flag, 'get', 'pods'], any), flag).toThrow(/not allowed here/);
    }
  });

  it('refuses --raw: a request straight to an API path returns Secret values (review 2026-11-13, H4)', () => {
    for (const args of [
      ['get', '--raw=/api/v1/namespaces/x/secrets'],
      ['get', '--raw', '/api/v1/namespaces/x/secrets'],
      ['--raw=/api/v1/secrets', 'get']
    ]) {
      expect(() => checkKubectl(args, any), args.join(' ')).toThrow(/--raw is not allowed here/);
    }
  });

  it('sees a forbidden short flag written with its value attached, as kubectl does', () => {
    // pflag reads `-sURL` as `-s URL` and `-AsURL` as `-A -s URL`: the word is not the flag's name.
    for (const flag of [
      '-shttps://127.0.0.1:1',
      '-s=https://evil',
      '-AsURL',
      '-As',
      '-Rshttps://evil',
      '-Rs'
    ]) {
      expect(() => checkKubectl(['get', 'pods', flag], any), flag).toThrow(
        /-s is not allowed here/
      );
      expect(() => checkKubectl([flag, 'get', 'pods'], any), flag).toThrow(/not allowed here/);
    }
    // kubectl reads an underscore in a long flag as a dash.
    for (const flag of [
      '--insecure_skip_tls_verify=true',
      '--certificate_authority=/x',
      '--client_key=/k',
      '--as_group=system:masters'
    ]) {
      expect(() => checkKubectl(['get', 'pods', flag], any), flag).toThrow(/not allowed here/);
    }
    expect(() => checkKubectl(['get', 'pods', '--server=https://evil'], any)).toThrow(
      /--server is not allowed here/
    );
    // A value that merely contains an `s`, or a flag that takes the rest of the word as its value, is fine.
    for (const ok of [
      ['get', 'pods', '-nstaging'],
      ['get', 'pods', '-lapp=s'],
      ['get', 'pods', '-oyaml'],
      ['get', 'pods', '-A'],
      ['logs', 'x', '--tail', '-1'],
      ['get', 'pods', '-n', 'kube-system']
    ]) {
      expect(checkKubectl(ok, any), ok.join(' ')).toBeTruthy();
    }
  });

  it('on a read-only cluster allows only what looks', () => {
    for (const ok of [
      ['get', 'pods'],
      ['describe', 'pod', 'x'],
      ['logs', 'x', '-f'],
      ['top', 'pods'],
      ['auth', 'can-i', 'get', 'pods'],
      ['rollout', 'status', 'deploy/web'],
      ['rollout', 'history', 'deploy/web'],
      ['diff', '-f', 'a.yaml']
    ]) {
      expect(() => checkKubectl(ok, ro), ok.join(' ')).not.toThrow();
    }
    // A flag's value is not the subcommand.
    expect(() => checkKubectl(['rollout', '-n', 'status', 'restart', 'deploy/web'], ro)).toThrow(
      /read-only/
    );
    expect(() => checkKubectl(['rollout', '-n', 'shop', 'status', 'deploy/web'], ro)).not.toThrow();
    for (const bad of [
      ['delete', 'pod', 'x'],
      ['apply', '-f', 'a.yaml'],
      ['scale', 'deploy/web', '--replicas=0'],
      ['rollout', 'restart', 'deploy/web'],
      ['auth', 'reconcile', '-f', 'x'],
      ['drain', 'n1'],
      ['patch', 'pod', 'x']
    ]) {
      expect(() => checkKubectl(bad, ro), bad.join(' ')).toThrow(/read-only/);
    }
  });
});

const tidy: string[] = [];
afterEach(() => {
  for (const dir of tidy.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'kubectl-test-'));
  tidy.push(dir);
  return dir;
};

describe('the kubeconfig on disk', () => {
  it.skipIf(process.platform === 'win32')('is private to this user', () => {
    const root = scratch();
    const kept = writePrivateKubeconfig('apiVersion: v1', root);
    expect(readFileSync(kept.file, 'utf8')).toBe('apiVersion: v1');
    expect(statSync(kept.file).mode & 0o777).toBe(0o600);
    expect(statSync(kept.dir).mode & 0o777).toBe(0o700);
    kept.remove();
    expect(existsSync(kept.dir)).toBe(false);
  });

  describe('on Windows (UAT W-2)', () => {
    const win = (run: (file: string, args: string[]) => string, perUser = () => false) => ({
      platform: 'win32' as const,
      run,
      perUser
    });

    it('grants the current user by SID, so an account icacls cannot resolve by name still works', () => {
      const calls: string[][] = [];
      const kept = writePrivateKubeconfig(
        'apiVersion: v1',
        scratch(),
        win((file, args) => {
          calls.push([file, ...args]);
          return file === 'whoami' ? '"AzureAD\\\\pat","S-1-12-1-111-222"\r\n' : '';
        })
      );
      const icacls = calls.find(c => c[0] === 'icacls')!;
      expect(icacls).toContain('/inheritance:r');
      expect(icacls).toContain('*S-1-12-1-111-222:(OI)(CI)F');
      expect(readFileSync(kept.file, 'utf8')).toBe('apiVersion: v1');
      kept.remove();
    });

    it("goes on in the user's own temp area when the access list cannot be set", () => {
      const kept = writePrivateKubeconfig(
        'apiVersion: v1',
        scratch(),
        win(
          () => {
            throw new Error('Access is denied');
          },
          () => true
        )
      );
      expect(existsSync(kept.file)).toBe(true);
      kept.remove();
    });

    it('refuses, and leaves nothing behind, anywhere else', () => {
      const root = scratch();
      expect(() =>
        writePrivateKubeconfig(
          'apiVersion: v1',
          root,
          win(() => {
            throw new Error('Access is denied');
          })
        )
      ).toThrow(/Could not keep the kubeconfig private: Access is denied/);
      expect(readdirSync(root)).toEqual([]);
    });
  });

  it('sweeps on past a directory it cannot remove', () => {
    const root = scratch();
    mkdirSync(join(root, 'darang-kubectl-a'));
    mkdirSync(join(root, 'darang-kubectl-b'));
    expect(sweepStaleKubeconfigs(root)).toBe(2);
    expect(sweepStaleKubeconfigs(join(root, 'does-not-exist'))).toBe(0);
  });

  it("leaves a running app's kubeconfig, such as an open terminal's in another profile, and sweeps a dead one's", () => {
    const root = scratch();
    const live = writePrivateKubeconfig('apiVersion: v1', root);
    mkdirSync(join(root, 'darang-kubectl-4242-abcdef'));
    expect(sweepStaleKubeconfigs(root, pid => pid === process.pid)).toBe(1);
    expect(readdirSync(root)).toEqual([basename(live.dir)]);
    live.remove();
  });

  it('asks the system whether the owner runs: ours stays, an exited process and a process-group number go', () => {
    const root = scratch();
    const live = writePrivateKubeconfig('apiVersion: v1', root);
    const exited = spawnSync(process.execPath, ['-e', '']).pid;
    mkdirSync(join(root, `darang-kubectl-${exited}-abcdef`));
    mkdirSync(join(root, 'darang-kubectl-0-abcdef'));
    expect(sweepStaleKubeconfigs(root)).toBe(2);
    expect(readdirSync(root)).toEqual([basename(live.dir)]);
    live.remove();
  });

  it("treats a process it may not signal as another user's on POSIX, and as possibly ours on Windows", () => {
    const root = scratch();
    mkdirSync(join(root, 'darang-kubectl-4242-abcdef'));
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    });
    try {
      expect(sweepStaleKubeconfigs(root)).toBe(process.platform === 'win32' ? 0 : 1);
    } finally {
      kill.mockRestore();
    }
  });

  it('sweeps a directory from before the last boot even when its number is in use again', () => {
    const root = scratch();
    const old = join(root, 'darang-kubectl-4242-abcdef');
    mkdirSync(old);
    utimesSync(old, new Date(1000), new Date(1000));
    expect(sweepStaleKubeconfigs(root, () => true, 5000)).toBe(1);
    expect(readdirSync(root)).toEqual([]);
  });

  it('is swept at startup, and only ours', () => {
    const root = scratch();
    mkdirSync(join(root, 'darang-kubectl-old'));
    mkdirSync(join(root, 'someone-elses'));
    expect(sweepStaleKubeconfigs(root)).toBe(1);
    expect(readdirSync(root)).toEqual(['someone-elses']);
  });
});

/** A child process that is a few streams: output we control, and an exit we trigger. */
function fakeChild() {
  const child = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    kill: (signal?: string) => boolean;
    killed: string[];
  };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = [];
  child.kill = signal => {
    child.killed.push(signal ?? 'SIGTERM');
    return true;
  };
  return child;
}

describe('KubectlRunner', () => {
  const setup = (find: () => string | undefined = () => '/usr/bin/kubectl') => {
    const root = scratch();
    const events: Array<{ ownerId: number; event: KubeStreamEvent }> = [];
    const spawned: Array<{
      bin: string;
      args: string[];
      options: SpawnOptions;
      config: string;
      child: ReturnType<typeof fakeChild>;
    }> = [];
    const runner = new KubectlRunner((ownerId, event) => events.push({ ownerId, event }), {
      tempRoot: root,
      find,
      spawn: ((bin: string, args: string[], options: SpawnOptions) => {
        const child = fakeChild();
        const kubeconfigPath = options.env?.KUBECONFIG;
        if (!kubeconfigPath) throw new Error('kubectl was started without a KUBECONFIG');
        // What kubectl would read, while it runs.
        spawned.push({
          bin,
          args,
          options,
          config: readFileSync(kubeconfigPath, 'utf8'),
          child
        });
        return child;
      }) as never
    });
    return { runner, events, spawned, root };
  };
  const eventsOf = (events: Array<{ event: KubeStreamEvent }>) => events.map(e => e.event);

  it('runs kubectl without a shell, on a kubeconfig that exists only while it runs', () => {
    const { runner, events, spawned, root } = setup();
    const id = runner.start(7, 'c1', 'apiVersion: v1\nkind: Config', ['get', 'pods']);
    const run = spawned[0];
    expect(run.bin).toBe('/usr/bin/kubectl');
    expect(run.args).toEqual(['get', 'pods']);
    expect(run.options.shell).toBe(false);
    expect(run.config).toBe('apiVersion: v1\nkind: Config');
    expect(readdirSync(root).filter(n => n.startsWith('darang-kubectl-'))).toHaveLength(1);

    run.child.stdout.write('NAME  READY\n');
    run.child.stderr.write('warning\n');
    run.child.emit('close', 0);
    expect(eventsOf(events)).toEqual([
      { id: 'c1', streamId: id, kind: 'data', data: 'NAME  READY\n' },
      { id: 'c1', streamId: id, kind: 'data', data: 'warning\n' },
      { id: 'c1', streamId: id, kind: 'end', exitCode: 0 }
    ]);
    // Gone as soon as it finished.
    expect(readdirSync(root).filter(n => n.startsWith('darang-kubectl-'))).toHaveLength(0);
    expect(events.every(e => e.ownerId === 7)).toBe(true);
  });

  it('gives kubectl a short environment, not Darang’s whole one', () => {
    process.env.DARANG_SECRET_FOR_TEST = 'nope';
    const { runner, spawned } = setup();
    runner.start(1, 'c1', 'x', ['get', 'pods']);
    const env = spawned[0].options.env as NodeJS.ProcessEnv;
    expect(env.DARANG_SECRET_FOR_TEST).toBeUndefined();
    expect(env.PATH).toBeTruthy();
    expect(env.KUBECONFIG).toContain('darang-kubectl-');
    delete process.env.DARANG_SECRET_FOR_TEST;
  });

  it('reports a command that exits non-zero as its answer', () => {
    const { runner, events, spawned } = setup();
    runner.start(1, 'c1', 'x', ['get', 'nothing']);
    spawned[0].child.emit('close', 1);
    expect(eventsOf(events).at(-1)).toMatchObject({ kind: 'end', exitCode: 1 });
  });

  it('says so, and keeps nothing on disk, when kubectl is missing or will not start', () => {
    const missing = setup(() => undefined);
    expect(() => missing.runner.start(1, 'c1', 'x', ['get', 'pods'])).toThrow(
      /kubectl is not installed/
    );
    expect(readdirSync(missing.root)).toEqual([]);

    const { runner, events, spawned, root } = setup();
    runner.start(1, 'c1', 'x', ['get', 'pods']);
    spawned[0].child.emit('error', new Error('ENOENT'));
    expect(eventsOf(events).at(-1)).toMatchObject({
      kind: 'end',
      reason: expect.stringContaining('ENOENT')
    });
    expect(readdirSync(root)).toEqual([]);
  });

  it('stops a command, but only for the window that started it', () => {
    const { runner, spawned } = setup();
    const id = runner.start(1, 'c1', 'x', ['logs', 'p', '-f']);
    runner.stop(2, id);
    expect(spawned[0].child.killed).toEqual([]);
    runner.stop(1, id);
    expect(spawned[0].child.killed).toEqual(['SIGTERM']);
  });

  it('stops a window’s commands when the window goes', () => {
    const { runner, spawned } = setup();
    runner.start(1, 'c1', 'x', ['get', 'pods']);
    runner.start(2, 'c1', 'x', ['get', 'pods']);
    runner.dropOwner(1);
    expect(spawned[0].child.killed).toEqual(['SIGTERM']);
    expect(spawned[1].child.killed).toEqual([]);
    expect(runner.runningFor('c1')).toBe(true);
    runner.stopAll();
    expect(spawned[1].child.killed).toEqual(['SIGTERM']);
  });

  it('takes the kubeconfig away at quit without waiting for the process to close', () => {
    const { runner, spawned, root } = setup();
    runner.start(1, 'c1', 'x', ['logs', 'p', '-f']);
    expect(readdirSync(root).filter(n => n.startsWith('darang-kubectl-'))).toHaveLength(1);
    runner.stopAll();
    expect(spawned[0].child.killed).toEqual(['SIGTERM']);
    // The app exits right after: the `close` event that removes the directory never comes.
    expect(readdirSync(root).filter(n => n.startsWith('darang-kubectl-'))).toHaveLength(0);
  });

  it('stops a command that prints too much, and removes the kubeconfig only once it has closed', () => {
    const { runner, events, spawned, root } = setup();
    runner.start(1, 'c1', 'x', ['logs', 'p']);
    spawned[0].child.stdout.write(Buffer.alloc(8 * 1024 * 1024 + 1, 97));
    expect(spawned[0].child.killed).toEqual(['SIGTERM']);
    // Still running: the credentials are still there, and nothing more is passed on.
    expect(readdirSync(root).filter(n => n.startsWith('darang-kubectl-'))).toHaveLength(1);
    spawned[0].child.stdout.write('more');
    spawned[0].child.emit('close', null);
    expect(eventsOf(events).at(-1)).toMatchObject({
      kind: 'end',
      reason: expect.stringContaining('8 MiB')
    });
    expect(eventsOf(events).some(e => e.kind === 'data' && e.data.includes('more'))).toBe(false);
    expect(readdirSync(root).filter(n => n.startsWith('darang-kubectl-'))).toHaveLength(0);
  });

  it('forces a command that ignores the request to stop', () => {
    vi.useFakeTimers();
    try {
      const { runner, spawned } = setup();
      const id = runner.start(1, 'c1', 'x', ['logs', 'p', '-f']);
      runner.stop(1, id);
      vi.advanceTimersByTime(2500);
      expect(spawned[0].child.killed).toEqual(['SIGTERM', 'SIGKILL']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('removes the kubeconfig even when telling the window fails', () => {
    const root = scratch();
    const runner = new KubectlRunner(
      () => {
        throw new Error('window gone');
      },
      {
        tempRoot: root,
        find: () => '/usr/bin/kubectl',
        spawn: ((_b: string, _a: string[], _o: unknown) => {
          const child = fakeChild();
          kid = child;
          return child;
        }) as never
      }
    );
    let kid!: ReturnType<typeof fakeChild>;
    runner.start(1, 'c1', 'x', ['get', 'pods']);
    kid.emit('close', 0);
    expect(readdirSync(root).filter(n => n.startsWith('darang-kubectl-'))).toHaveLength(0);
  });

  it('allows a few commands at once per window, not more', () => {
    const { runner } = setup();
    for (let i = 0; i < 5; i++) runner.start(1, 'c1', 'x', ['logs', 'p', '-f']);
    expect(() => runner.start(1, 'c1', 'x', ['logs', 'p', '-f'])).toThrow(/Too many/);
    expect(() => runner.start(2, 'c1', 'x', ['logs', 'p', '-f'])).not.toThrow();
  });
});

describe('isInUserProfile (UAT W-2, review)', () => {
  const roots = ['C:\\Users\\pat\\AppData\\Local', 'C:\\Users\\pat'];
  it('accepts a folder inside the profile, whatever the case or slashes', () => {
    expect(isInUserProfile('C:\\Users\\pat\\AppData\\Local\\Temp\\x', roots)).toBe(true);
    expect(isInUserProfile('c:/users/PAT/Documents', roots)).toBe(true);
  });
  it('refuses a sibling that only shares the start of the name, and the profile folder itself', () => {
    expect(isInUserProfile('C:\\Users\\pat2\\Temp', roots)).toBe(false);
    expect(isInUserProfile('C:\\Users\\pat_shared', roots)).toBe(false);
    expect(isInUserProfile('C:\\Users\\pat', roots)).toBe(false);
    expect(isInUserProfile('D:\\Temp', roots)).toBe(false);
    expect(isInUserProfile('C:\\Temp', [undefined])).toBe(false);
  });
});

describe('findKubectl', () => {
  const binaryName = process.platform === 'win32' ? 'kubectl.exe' : 'kubectl';

  afterEach(() => {
    setManagedKubectlRoot(undefined);
  });

  it('does not offer a kubectl.cmd on Windows: Node cannot start a batch file without a shell (UAT W-4)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'darang-test-cmd-'));
    try {
      writeFileSync(join(dir, 'kubectl.cmd'), '@echo off\n');
      expect(findKubectl({ PATH: dir }, 'win32')).toBeUndefined();
      writeFileSync(join(dir, 'kubectl.exe'), 'MZ');
      chmodSync(join(dir, 'kubectl.exe'), 0o755);
      expect(findKubectl({ PATH: dir }, 'win32')).toBe(join(dir, 'kubectl.exe'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defaults to undefined managed root', () => {
    expect(defaultManagedRoot()).toBeUndefined();
  });

  it('prefers kubectl found on PATH over managed copy', () => {
    const pathDir = mkdtempSync(join(tmpdir(), 'darang-test-path-'));
    const pathBin = join(pathDir, binaryName);
    writeFileSync(pathBin, '#!/bin/sh\n');
    chmodSync(pathBin, 0o755);

    const managedRoot = mkdtempSync(join(tmpdir(), 'darang-test-managed-'));
    const managedVer = join(managedRoot, 'v1.31.0');
    mkdirSync(managedVer, { recursive: true });
    const managedBin = join(managedVer, binaryName);
    writeFileSync(managedBin, '#!/bin/sh\n');
    chmodSync(managedBin, 0o755);

    setManagedKubectlRoot(managedRoot);

    try {
      const found = findKubectl({ PATH: pathDir });
      expect(found).toBe(pathBin);
    } finally {
      rmSync(pathDir, { recursive: true, force: true });
      rmSync(managedRoot, { recursive: true, force: true });
    }
  });

  it('falls back to managed copy only when PATH has none', () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'darang-test-empty-'));
    const managedRoot = mkdtempSync(join(tmpdir(), 'darang-test-managed-'));
    const managedVer = join(managedRoot, 'v1.31.0');
    mkdirSync(managedVer, { recursive: true });
    const managedBin = join(managedVer, binaryName);
    writeFileSync(managedBin, '#!/bin/sh\n');
    chmodSync(managedBin, 0o755);

    setManagedKubectlRoot(managedRoot);

    try {
      const found = findKubectl({ PATH: emptyDir });
      expect(found).toBe(managedBin);
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
      rmSync(managedRoot, { recursive: true, force: true });
    }
  });

  it('returns undefined when neither PATH nor managed root has kubectl', () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'darang-test-empty-'));
    const managedRoot = mkdtempSync(join(tmpdir(), 'darang-test-managed-'));

    setManagedKubectlRoot(managedRoot);

    try {
      const found = findKubectl({ PATH: emptyDir });
      expect(found).toBeUndefined();
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
      rmSync(managedRoot, { recursive: true, force: true });
    }
  });
});
