import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  accessSync,
  chmodSync,
  constants,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { homedir, tmpdir, uptime } from 'node:os';
import { delimiter, join, win32 } from 'node:path';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import {
  BOOLEAN_SHORT_FLAGS,
  firstPositional,
  flagName,
  VALUE_FLAGS
} from '@ext/kubernetes/shared/kubectlArgs';
import { baseEnvironment } from './client/execCredential';
import { managedKubectlPath } from './kubectlInstall';
import { errorCode, errorMessage } from '@shared/utils/errors';

/**
 * A local `kubectl` for a cluster. There is no pseudo-terminal in the app, so this is a command runner: a line in,
 * one `kubectl` process out, its output streamed back. The cluster's credentials reach `kubectl` as a kubeconfig
 * file, which is the one place a kubeconfig is on disk, so it exists only for the life of one command.
 */

// ── the line ─────────────────────────────────

const MAX_ARGS = 64;
const MAX_ARG_LENGTH = 8192;

/**
 * Split a line into arguments the way a shell would for quotes and backslashes, and do nothing else: no pipes,
 * redirects, variables or globs. A `|` is just a character, and the process is started without a shell.
 *
 * On Windows a backslash is a path separator, not an escape: `-f C:\Users\x\a.yaml` keeps its backslashes. Only a run of them
 * before a double quote means something, as in the C runtime: 2n backslashes then a quote are n backslashes and the quote closes
 * (or opens) a string, 2n+1 are n backslashes and a literal quote. So `"C:\dir\\"` is `C:\dir\`, and `"say \"hi\""` is `say "hi"`.
 */
export function splitCommandLine(line: string, windows = process.platform === 'win32'): string[] {
  const args: string[] = [];
  let current = '';
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (windows && ch === '\\' && quote !== "'") {
      let run = 1;
      while (line[i + run] === '\\') run++;
      started = true;
      if (line[i + run] === '"') {
        current += '\\'.repeat(run >> 1);
        if (run & 1) {
          current += '"';
          i += run; // the quote is consumed too
        } else {
          i += run - 1; // the quote is next: it opens or closes a string
        }
      } else {
        current += '\\'.repeat(run);
        i += run - 1;
      }
    } else if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
    } else if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === '\\' && i + 1 < line.length && '"\\$`'.includes(line[i + 1]))
        current += line[++i];
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (ch === '\\' && i + 1 < line.length) {
      current += line[++i];
      started = true;
    } else if (/\s/.test(ch)) {
      if (started || current) args.push(current);
      current = '';
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (quote) throw new Error('A quote is not closed.');
  if (started || current) args.push(current);
  if (args.length > MAX_ARGS || args.some(a => a.length > MAX_ARG_LENGTH)) {
    throw new Error('That command is too long.');
  }
  return args;
}

// ── what may run ─────────────────────────────

/** kubectl's own verbs. Anything else would be looked up as a plugin on PATH (`kubectl-foo`), and is refused. */
const VERBS = new Set([
  'annotate',
  'api-resources',
  'api-versions',
  'apply',
  'auth',
  'autoscale',
  'certificate',
  'cluster-info',
  'cordon',
  'create',
  'delete',
  'describe',
  'diff',
  'drain',
  'events',
  'explain',
  'expose',
  'get',
  'help',
  'kustomize',
  'label',
  'logs',
  'patch',
  'replace',
  'rollout',
  'run',
  'scale',
  'set',
  'taint',
  'top',
  'uncordon',
  'version',
  'wait'
]);

/** Verbs that need a terminal or open a port: use the Shell or Forwards tab. */
const NEEDS_TERMINAL = new Set(['exec', 'attach', 'edit', 'port-forward', 'proxy', 'cp', 'debug']);
/** `config` can print the kubeconfig (`config view --raw`), `plugin` and `completion` are not for this. */
const NEVER = new Set(['config', 'plugin', 'completion']);

/** What a read-only cluster allows: verbs that look, never change. */
const READ_VERBS = new Set([
  'get',
  'describe',
  'logs',
  'top',
  'explain',
  'api-resources',
  'api-versions',
  'version',
  'cluster-info',
  'events',
  'diff',
  'wait',
  'help'
]);

/** Flags that change who or where kubectl talks to, or print credentials. The cluster is the one it was opened on. */
const FORBIDDEN_FLAGS = new Set([
  'kubeconfig',
  'server',
  's',
  'token',
  'as',
  'as-group',
  'as-uid',
  'context',
  'cluster',
  'user',
  'username',
  'password',
  'client-certificate',
  'client-key',
  'certificate-authority',
  'insecure-skip-tls-verify',
  'tls-server-name',
  'cache-dir',
  'raw-config',
  // A request straight to an API path (`get --raw=/api/v1/namespaces/x/secrets`) returns whatever is there, Secret values included.
  'raw'
]);

/**
 * The forbidden flag an argument carries, as it should be named to the person, or undefined. Besides `--server=x` and
 * `--server`, kubectl (pflag) reads `-sx` as `-s x` and `-As x` as `-A -s x`, so a short word is walked flag by flag
 * until a flag that takes a value swallows the rest of it.
 */
function forbiddenFlag(arg: string): string | undefined {
  if (!arg.startsWith('-') || arg === '-') return undefined;
  if (arg.startsWith('--')) {
    const name = flagName(arg);
    return FORBIDDEN_FLAGS.has(name) ? `--${name}` : undefined;
  }
  for (const char of arg.slice(1)) {
    if (char === '=') return undefined;
    if (FORBIDDEN_FLAGS.has(char)) return `-${char}`;
    if (!BOOLEAN_SHORT_FLAGS.has(char)) return undefined; // takes a value: the rest of the word is that value
  }
  return undefined;
}

/**
 * Check a command and return its arguments (a leading `kubectl` is dropped). Throws a message fit to show.
 * `readOnly` allows only the verbs that look.
 */
export function checkKubectl(args: string[], options: { readOnly: boolean }): string[] {
  const list = args[0] === 'kubectl' ? args.slice(1) : [...args];
  if (list.length === 0) throw new Error('Type a kubectl command, for example: get pods');

  // Flags are checked wherever they stand, before or after the verb; `--` ends them.
  for (const arg of list) {
    if (arg === '--') break;
    const forbidden = forbiddenFlag(arg);
    if (forbidden) {
      throw new Error(
        `${forbidden} is not allowed here: commands run against the cluster this was opened on, with its own credentials.`
      );
    }
  }

  let verb: string | undefined;
  let verbAt = -1;
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    if (arg === '--') break;
    if (arg.startsWith('-')) {
      if (VALUE_FLAGS.has(flagName(arg)) && !arg.includes('=')) i++;
      continue;
    }
    verb = arg;
    verbAt = i;
    break;
  }
  if (!verb) throw new Error('Type a kubectl command, for example: get pods');

  if (NEVER.has(verb)) {
    throw new Error(
      `"kubectl ${verb}" is not available here: it can print or change the kubeconfig.`
    );
  }
  if (NEEDS_TERMINAL.has(verb)) {
    throw new Error(
      `"kubectl ${verb}" needs a terminal or a port. Use the Shell tab for exec, and Forwards for port-forward.`
    );
  }
  if (!VERBS.has(verb)) {
    throw new Error(`"${verb}" is not a kubectl command. (Plugins are not run from here.)`);
  }
  const rest = list.slice(verbAt + 1);
  if (verb === 'run' && list.some(a => /^(-[a-zA-Z]*[it][a-zA-Z]*|--stdin|--tty)$/.test(a))) {
    throw new Error('An interactive "kubectl run" needs a terminal. Use the Shell tab.');
  }
  if (options.readOnly) {
    const sub = firstPositional(rest);
    const reads =
      READ_VERBS.has(verb) ||
      (verb === 'auth' && (sub === 'can-i' || sub === 'whoami')) ||
      (verb === 'rollout' && (sub === 'status' || sub === 'history'));
    if (!reads) {
      throw new Error(
        `This cluster is read-only, so "kubectl ${verb}" is not allowed. Turn read-only off in its connection settings.`
      );
    }
  }
  return list;
}

// ── finding kubectl ──────────────────────────

let managedKubectlRoot: string | undefined = undefined;

/** Configure the folder where app-managed kubectl binaries are stored. */
export function setManagedKubectlRoot(path: string | undefined): void {
  managedKubectlRoot = path;
}

export function defaultManagedRoot(): string | undefined {
  return managedKubectlRoot;
}

/** `kubectl` on the PATH a terminal would have (a desktop app is often started without it), falling back to the managed copy. */
export function findKubectl(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  const path = baseEnvironment(env, homedir()).PATH ?? '';
  // Not `kubectl.cmd`: Node refuses to start a batch file without a shell (EINVAL since Node 20), and a shell is the one
  // thing this runner never uses. Scoop, Chocolatey and winget put an `.exe` on the path.
  const names = platform === 'win32' ? ['kubectl.exe'] : ['kubectl'];
  for (const dir of path.split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = join(dir, name);
      try {
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        // not here
      }
    }
  }
  const root = defaultManagedRoot();
  return root ? managedKubectlPath(root) : undefined;
}

// ── the kubeconfig on disk, for one command ──

const DIR_PREFIX = 'darang-kubectl-';
/** The app that made a directory (`darang-kubectl-<pid>-XXXXXX`); older names carry none. */
const OWNER_PID = /^darang-kubectl-(\d+)-/;

/**
 * A directory only this user can read, holding the kubeconfig. `0700`/`0600` on POSIX; on Windows those bits mean
 * nothing, so the directory's access list is reduced to the current user (and we refuse to go on if that fails).
 */
export function writePrivateKubeconfig(
  kubeconfig: string,
  root = tmpdir(),
  host: {
    platform?: NodeJS.Platform;
    /** Runs `icacls`/`whoami`; tests replace it. */
    run?: (file: string, args: string[]) => string;
    /** The user's own temp area, where a directory is private to them whatever the ACL says. */
    perUser?: (dir: string) => boolean;
  } = {}
): { dir: string; file: string; remove(): void } {
  const platform = host.platform ?? process.platform;
  const run =
    host.run ??
    ((file: string, args: string[]) =>
      // A bound: a hung ACL tool must not hold the main thread for the rest of the session.
      execFileSync(file, args, {
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
        windowsHide: true
      }).toString());
  const dir = mkdtempSync(join(root, `${DIR_PREFIX}${process.pid}-`));
  const remove = () => rmSync(dir, { recursive: true, force: true });
  try {
    if (platform === 'win32') {
      restrictToCurrentUserOnWindows(dir, run, host.perUser ?? isInUserProfile);
    } else {
      chmodSync(dir, 0o700);
    }
    const file = join(dir, 'config');
    writeFileSync(file, kubeconfig, { mode: 0o600 });
    return { dir, file, remove };
  } catch (err) {
    remove();
    throw new Error(`Could not keep the kubeconfig private: ${errorMessage(err)}`);
  }
}

/** The signed-in user's SID, which names them whatever kind of account it is (local, Microsoft, Entra). */
function currentUserSid(run: (file: string, args: string[]) => string): string {
  const out = run('whoami', ['/user', '/fo', 'csv', '/nh']);
  const sid = /"(S-1-[0-9-]+)"/.exec(out)?.[1];
  if (!sid) throw new Error('could not tell who is signed in');
  return sid;
}

/** Whether `dir` is inside the signed-in user's profile folder (a whole-folder match: `C:\\Users\\pat2` is not inside `C:\\Users\\pat`). */
export function isInUserProfile(
  dir: string,
  roots = [process.env.LOCALAPPDATA, process.env.USERPROFILE]
): boolean {
  return roots.some(root => {
    if (!root) return false;
    const rel = win32.relative(root.toLowerCase(), dir.toLowerCase());
    return rel !== '' && !rel.startsWith('..') && !win32.isAbsolute(rel);
  });
}

/**
 * Reduce a directory's access list to the current user, by SID (`DOMAIN\name` does not resolve for every Microsoft or
 * Entra account). When that cannot be done the directory is still the user's own, if it sits in their profile (the default
 * temp area is private to them by its inherited access list); anywhere else the run is refused.
 */
function restrictToCurrentUserOnWindows(
  dir: string,
  run: (file: string, args: string[]) => string,
  perUser: (dir: string) => boolean
): void {
  try {
    run('icacls', [dir, '/inheritance:r', '/grant:r', `*${currentUserSid(run)}:(OI)(CI)F`]);
  } catch (err) {
    if (!perUser(dir)) throw err;
  }
}

/**
 * Whether a process of ours may be running. On POSIX `EPERM` is another user's process, which cannot read a `0700`
 * directory of ours; on Windows it can also be one of ours that we may not signal. 0 and out-of-range values would
 * address a process group instead.
 */
function isRunning(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return process.platform === 'win32' && errorCode(err) === 'EPERM';
  }
}

/**
 * Remove what a crashed run left behind. Called when the app starts. A directory whose app is still running stays: another
 * profile's Darang shares the temp directory and may have a terminal open on it. One older than the last boot goes
 * whatever its number, since a later process may have been given it.
 */
export function sweepStaleKubeconfigs(
  root = tmpdir(),
  running: (pid: number) => boolean = isRunning,
  bootedAt = Date.now() - uptime() * 1000
): number {
  let removed = 0;
  let names: string[] = [];
  try {
    names = readdirSync(root);
  } catch {
    return 0; // an unreadable temp directory has nothing of ours to find
  }
  for (const name of names) {
    if (!name.startsWith(DIR_PREFIX)) continue;
    const owner = OWNER_PID.exec(name)?.[1];
    try {
      if (owner && running(Number(owner)) && statSync(join(root, name)).mtimeMs > bootedAt)
        continue;
      rmSync(join(root, name), { recursive: true, force: true });
      removed++;
    } catch {
      // another user's directory on a shared /tmp: the rest are still swept
    }
  }
  return removed;
}

// ── running ──────────────────────────────────

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_RUNS_PER_WINDOW = 5;
const KILL_AFTER_MS = 2000;

interface Run {
  ownerId: number;
  child: ChildProcess;
  clusterId: string;
  stop(reason?: string): void;
  /** Remove the private kubeconfig now, without waiting for the process to close. */
  removeNow(): void;
}

type SpawnFn = typeof spawn;

export class KubectlRunner {
  private readonly runs = new Map<string, Run>();

  constructor(
    private readonly deliver: (ownerId: number, event: KubeStreamEvent) => void,
    private readonly options: {
      spawn?: SpawnFn;
      find?: () => string | undefined;
      tempRoot?: string;
    } = {}
  ) {}

  /** Where kubectl is, or nothing. */
  installed(): string | undefined {
    return (this.options.find ?? findKubectl)();
  }

  /** Run `kubectl <args>` against the kubeconfig. Returns the id its output arrives on. */
  start(ownerId: number, clusterId: string, kubeconfig: string, args: string[]): string {
    const binary = this.installed();
    if (!binary) {
      throw new Error(
        'kubectl is not installed (or not on your PATH). Install it from https://kubernetes.io/docs/tasks/tools/ and try again.'
      );
    }
    const mine = [...this.runs.values()].filter(r => r.ownerId === ownerId).length;
    if (mine >= MAX_RUNS_PER_WINDOW) {
      throw new Error('Too many commands are running. Stop one first.');
    }
    const streamId = randomUUID();
    const kept = writePrivateKubeconfig(kubeconfig, this.options.tempRoot);
    const env = { ...baseEnvironment(), KUBECONFIG: kept.file };
    let child: ChildProcess;
    try {
      child = (this.options.spawn ?? spawn)(binary, args, {
        shell: false,
        env,
        cwd: this.options.tempRoot ?? tmpdir(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (err) {
      kept.remove();
      throw err;
    }

    let ended = false;
    /** Asked to stop: no more output is passed on, and the end comes when the process has really closed. */
    let stopping = false;
    let stopReason: string | undefined;
    let output = 0;
    let killTimer: NodeJS.Timeout | undefined;
    const decoders = { out: new StringDecoder('utf8'), err: new StringDecoder('utf8') };
    const send = (event: KubeStreamEvent) => this.deliver(ownerId, event);
    const finish = (event: { exitCode?: number; reason?: string }) => {
      if (ended) return;
      ended = true;
      if (killTimer) clearTimeout(killTimer);
      try {
        for (const decoder of Object.values(decoders)) {
          const rest = decoder.end();
          if (rest) send({ id: clusterId, streamId, kind: 'data', data: rest });
        }
      } catch {
        // the window is gone: the credentials must still be removed
      } finally {
        try {
          kept.remove();
        } catch {
          // left for the sweep at the next start
        }
        this.runs.delete(streamId);
      }
      try {
        send({ id: clusterId, streamId, kind: 'end', ...event });
      } catch {
        // nobody to tell
      }
    };
    // The process is asked to end, then forced to; the kubeconfig stays until it has closed, because a file a
    // running process holds open cannot be removed on every system.
    const stop = (reason?: string) => {
      if (ended || stopping) return;
      stopping = true;
      stopReason = reason;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_AFTER_MS);
      killTimer.unref();
    };
    const onData = (which: 'out' | 'err') => (chunk: Buffer) => {
      if (ended || stopping) return;
      output += chunk.length;
      const data = decoders[which].write(chunk);
      if (data) send({ id: clusterId, streamId, kind: 'data', data });
      if (output > MAX_OUTPUT_BYTES) {
        stop('The output went over 8 MiB, so the command was stopped.');
      }
    };
    child.stdout?.on('data', onData('out'));
    child.stderr?.on('data', onData('err'));
    child.on('error', err => finish({ reason: `Could not run kubectl: ${err.message}` }));
    child.on('close', code =>
      finish({
        ...(code === null ? {} : { exitCode: code }),
        ...(stopReason ? { reason: stopReason } : {})
      })
    );
    const removeNow = () => {
      try {
        kept.remove();
      } catch {
        // a system that will not remove a file a process holds open: left for the sweep at the next start
      }
    };
    this.runs.set(streamId, { ownerId, child, clusterId, stop, removeNow });
    return streamId;
  }

  /** Only the window that started a command may stop it. */
  stop(ownerId: number, streamId: string): void {
    const run = this.runs.get(streamId);
    if (run?.ownerId === ownerId) run.stop();
  }

  /** A window went away. */
  dropOwner(ownerId: number): void {
    for (const run of [...this.runs.values()]) if (run.ownerId === ownerId) run.stop();
  }

  /** Whether a command is running for a cluster (it should not be closed under it). */
  runningFor(clusterId: string): boolean {
    return [...this.runs.values()].some(r => r.clusterId === clusterId);
  }

  /**
   * The app is quitting: stop every command and take its kubeconfig away at once. The process is asked to end, but the app
   * does not wait for it to close, and the `close` that would remove the directory never runs.
   */
  stopAll(): void {
    for (const run of [...this.runs.values()]) {
      run.stop();
      run.removeNow();
    }
  }
}
