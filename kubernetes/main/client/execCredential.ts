import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { KubeApiError } from './errors';

/** The `exec` stanza of a kubeconfig user, as written. */
export interface ExecStanza {
  command: string;
  args?: string[];
  env?: Array<{ name: string; value?: string }>;
  apiVersion?: string;
}

/** What a credential plugin answered: a token, or a client certificate, and when it lapses. */
export interface ExecCredential {
  token?: string;
  clientCertificateData?: string;
  clientKeyData?: string;
  /** Epoch milliseconds. */
  expiresAt?: number;
}

export type PluginRunner = (stanza: ExecStanza, clusterServer: string) => Promise<ExecCredential>;

const PLUGIN_TIMEOUT_MS = 30_000;
const PLUGIN_MAX_BUFFER = 1024 * 1024;

/**
 * Where plugins usually live. A desktop app started from the dock or a launcher does not get the PATH
 * a terminal has, so `aws` or `gke-gcloud-auth-plugin` would not be found without these.
 */
export function pluginPath(
  home: string,
  current = process.env.PATH ?? '',
  platform: NodeJS.Platform = process.platform
): string {
  const extra =
    platform === 'win32'
      ? // Where the install panel tells a person to put kubectl, so a plugin installed the same way is found too.
        [join(home, '.local', 'bin')]
      : [
          '/usr/local/bin',
          '/opt/homebrew/bin',
          '/usr/local/sbin',
          '/snap/bin',
          join(home, '.local', 'bin'),
          join(home, 'bin'),
          join(home, '.krew', 'bin')
        ];
  return [...current.split(delimiter).filter(Boolean), ...extra].join(delimiter);
}

/**
 * What any tool needs of Darang's environment (PATH, HOME and the like) and nothing else, for a command that
 * runs a credential plugin or `kubectl`.
 */
export function baseEnvironment(
  base: NodeJS.ProcessEnv = process.env,
  home = homedir()
): NodeJS.ProcessEnv {
  const inherited: NodeJS.ProcessEnv = {};
  for (const key of [
    'HOME',
    'USER',
    'LOGNAME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'SystemRoot',
    // Windows: PowerShell and the tools it starts need these to find their modules, `cmd` and the system drive.
    'SystemDrive',
    'PSModulePath',
    'ComSpec',
    'PATHEXT',
    'windir',
    'TMPDIR',
    'TEMP',
    'TMP',
    'LANG',
    'XDG_CONFIG_HOME',
    'XDG_CACHE_HOME',
    'XDG_RUNTIME_DIR',
    'SSH_AUTH_SOCK',
    'AWS_PROFILE',
    'AWS_REGION',
    'AWS_DEFAULT_REGION',
    'KUBECONFIG',
    // Windows resolves `aws` to `aws.cmd` through these.
    'PATHEXT',
    'COMSPEC',
    'ProgramData',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'windir'
  ]) {
    if (base[key] !== undefined) inherited[key] = base[key];
  }
  return { ...inherited, PATH: pluginPath(home, base.PATH) };
}

/**
 * The environment a plugin gets: the kubeconfig's own `env` entries and `KUBERNETES_EXEC_INFO`, on top
 * of a deliberately short list of what any tool needs (PATH, HOME, and the like). Not the whole
 * environment of Darang.
 */
export function pluginEnvironment(
  stanza: ExecStanza,
  clusterServer: string,
  base: NodeJS.ProcessEnv = process.env,
  home = homedir()
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = baseEnvironment(base, home);
  for (const { name, value } of stanza.env ?? []) {
    if (name) env[name] = value ?? '';
  }
  env.KUBERNETES_EXEC_INFO = JSON.stringify({
    apiVersion: stanza.apiVersion ?? 'client.authentication.k8s.io/v1',
    kind: 'ExecCredential',
    spec: { interactive: false, cluster: { server: clusterServer } }
  });
  return env;
}

/** Read an `ExecCredential` the way `kubectl` does, or say what is wrong with it. */
export function parseExecCredential(stdout: string, now: number): ExecCredential {
  let doc: { kind?: string; status?: Record<string, unknown> };
  try {
    doc = JSON.parse(stdout);
  } catch {
    throw new KubeApiError('The credential plugin did not print JSON.');
  }
  if (doc.kind !== 'ExecCredential' || !doc.status) {
    throw new KubeApiError('The credential plugin did not print an ExecCredential.');
  }
  const status = doc.status;
  const token = typeof status.token === 'string' ? status.token : undefined;
  const cert =
    typeof status.clientCertificateData === 'string' ? status.clientCertificateData : undefined;
  const key = typeof status.clientKeyData === 'string' ? status.clientKeyData : undefined;
  if (!token && !(cert && key)) {
    throw new KubeApiError('The credential plugin returned neither a token nor a certificate.');
  }
  const stamp =
    typeof status.expirationTimestamp === 'string' ? Date.parse(status.expirationTimestamp) : NaN;
  return {
    token,
    clientCertificateData: cert,
    clientKeyData: key,
    // A plugin that names no expiry is good for as long as it works; ask again after a while anyway.
    expiresAt: Number.isFinite(stamp) ? stamp : now + 5 * 60 * 1000
  };
}

/**
 * Run an approved credential plugin. Main has already checked that the user trusts this exact command
 * (`KubeExecTrustRepository`); this runs it, with no shell, a short environment, a time limit and a cap
 * on its output. `kubectl` itself would spawn the same command.
 */
export const runExecPlugin: PluginRunner = (stanza, clusterServer) =>
  new Promise((resolve, reject) => {
    execFile(
      stanza.command,
      stanza.args ?? [],
      {
        env: pluginEnvironment(stanza, clusterServer),
        cwd: homedir(),
        timeout: PLUGIN_TIMEOUT_MS,
        maxBuffer: PLUGIN_MAX_BUFFER,
        windowsHide: true
      },
      (err, stdout, stderr) => {
        if (err) {
          const code = (err as NodeJS.ErrnoException).code;
          const detail =
            code === 'ENOENT'
              ? `${stanza.command} was not found. Install it, or add its folder to your PATH.`
              : code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
                ? `${stanza.command} printed more than a login token should.`
                : (err as { killed?: boolean }).killed
                  ? `${stanza.command} took longer than ${PLUGIN_TIMEOUT_MS / 1000} seconds.`
                  : `${stanza.command} failed${stderr ? `: ${stderr.trim().split('\n').pop()}` : '.'}`;
          reject(
            new KubeApiError(`The credential plugin could not run. ${detail}`, undefined, code)
          );
          return;
        }
        try {
          resolve(parseExecCredential(stdout, Date.now()));
        } catch (parseError) {
          reject(parseError);
        }
      }
    );
  });
