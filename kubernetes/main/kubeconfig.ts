import { createHash } from 'crypto';
import { readdirSync, readFileSync, statSync } from 'fs';
import { homedir } from 'os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'path';
import { parse, stringify } from 'yaml';
import { isLoopbackHost } from '@shared/utils/localConnection';
import type {
  KubeAuthKind,
  KubeContextInfo,
  KubeCredentialSource,
  KubeExecPlugin,
  KubeLocalConfig
} from '@ext/kubernetes/shared/types';
import { resolveKeyPath, toStoredKeyPath } from '@host/main/keyPath';
import { errorMessage } from '@shared/utils/errors';

/**
 * Reading, describing and minimising kubeconfigs. Pure apart from the injected file
 * access; nothing here talks to a cluster or runs a credential plugin.
 *
 * A kubeconfig is credentials, and one that names a file is a request to read it:
 * `tokenFile: ~/.ssh/id_rsa` would send that file to the API server as a bearer
 * token. So a **pasted** kubeconfig may not reference files at all (it must embed its
 * credentials); only one the user chose from disk may, and the files it names are
 * reported before anything is read.
 */

/** A kubeconfig larger than this is not a kubeconfig. */
const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
/** A referenced certificate, key or token larger than this is not one. */
const MAX_REFERENCED_FILE_BYTES = 1024 * 1024;
/** A token that expires sooner than this would 401 within days of being sealed. */
const SHORT_LIVED_TOKEN_MS = 7 * 24 * 60 * 60 * 1000;

type Obj = Record<string, unknown>;

interface Named {
  name: string;
  [key: string]: unknown;
}

/** The parts of a kubeconfig this module reads. Everything is optional: files in the wild are sloppy. */
export interface RawKubeconfig {
  apiVersion?: unknown;
  kind?: unknown;
  'current-context'?: unknown;
  clusters?: Array<Named & { cluster?: Obj }>;
  users?: Array<Named & { user?: Obj }>;
  contexts?: Array<Named & { context?: Obj }>;
}

export interface KubeconfigFiles {
  /** Reads a file named by a kubeconfig. Throws when it cannot, or when it is too large. */
  readFile(path: string, maxBytes?: number): Buffer;
  /** Directory entries, or an empty list when the directory does not exist. */
  listDir(path: string): string[];
  isFile(path: string): boolean;
  home: string;
  env: { KUBECONFIG?: string };
}

export const realFiles: KubeconfigFiles = {
  readFile(path, maxBytes = MAX_REFERENCED_FILE_BYTES) {
    const info = statSync(path);
    if (!info.isFile()) throw new Error(`${path} is not a file.`);
    if (info.size > maxBytes) throw new Error(`${path} is too large.`);
    return readFileSync(path);
  },
  listDir(path) {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  },
  isFile(path) {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  home: homedir(),
  env: process.env
};

const asObj = (value: unknown): Obj | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : undefined;
const asStr = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;
const asList = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/** Parse a kubeconfig, or say why the text is not one. */
export function parseKubeconfig(text: string): RawKubeconfig {
  if (Buffer.byteLength(text, 'utf8') > MAX_CONFIG_BYTES) {
    throw new Error('This is too large to be a kubeconfig.');
  }
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (err) {
    throw new Error(`This is not valid YAML: ${errorMessage(err)}`);
  }
  const obj = asObj(doc);
  if (!obj || obj.kind !== 'Config') {
    throw new Error('This is not a kubeconfig (expected kind: Config).');
  }
  if (obj.apiVersion !== undefined && obj.apiVersion !== 'v1') {
    throw new Error(`Unsupported kubeconfig apiVersion: ${String(obj.apiVersion)}.`);
  }
  return obj as RawKubeconfig;
}

/** Whether text looks like a kubeconfig, without throwing. Used when something is pasted. */
export function looksLikeKubeconfig(text: string): boolean {
  if (text.length > MAX_CONFIG_BYTES || !/\bkind:\s*['"]?Config['"]?\b/.test(text)) return false;
  try {
    parseKubeconfig(text);
    return true;
  } catch {
    return false;
  }
}

// ── Describing ──────────────────────────────

const findNamed = <T extends { name: string }>(list: T[] | undefined, name: string | undefined) =>
  name === undefined ? undefined : asList<T>(list).find(item => item?.name === name);

/** The `exp` of a JWT in seconds, or undefined when `token` is not a decodable JWT. */
export function jwtExpiry(token: string): number | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Obj;
    return typeof payload.exp === 'number' ? payload.exp : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The command as it will run. A kubeconfig chosen from disk may name it relative to its own folder
 * (kubectl's rule) or under `~`; both become absolute so a preview, a saved copy and an approval all
 * describe, and hash, the same command. Pasted text has no folder, so its command is left alone.
 */
function resolveExecCommand(command: string, opts?: DescribeOptions): string {
  if (!opts?.fromFile) return command;
  if (command === '~' || command.startsWith('~/'))
    return resolveRef(command, opts.baseDir, opts.home);
  if (command.includes('/') && !isAbsolute(command)) return resolve(opts.baseDir ?? '.', command);
  return command;
}

/** The command a user's `exec` stanza would run, and the hash an approval is keyed on. */
export function describeExec(
  user: Obj | undefined,
  opts?: DescribeOptions
): KubeExecPlugin | undefined {
  const exec = asObj(user?.exec);
  const rawCommand = asStr(exec?.command);
  if (!exec || !rawCommand) return undefined;
  const command = resolveExecCommand(rawCommand, opts);
  const args = asList<unknown>(exec.args).map(String);
  const env = asList<Obj>(exec.env)
    .filter(e => asStr(e?.name) !== undefined)
    .map(e => `${String(e.name)}=${String(e.value ?? '')}`);
  const apiVersion = asStr(exec.apiVersion);
  const hash = createHash('sha256')
    .update(JSON.stringify([command, args, env, apiVersion ?? '']))
    .digest('hex');
  return { command, args, env, apiVersion, hash };
}

interface Credentials {
  authKind: KubeAuthKind;
  credentialSource: KubeCredentialSource;
  credentialNote?: string;
}

/** What kind of credentials a user has, and whether a sealed copy of them would go stale. */
export function classifyCredentials(user: Obj | undefined, now: number): Credentials {
  if (!user) return { authKind: 'none', credentialSource: 'sealed' };
  // An exec stanza wins: kubectl tries it before anything else on the user.
  if (describeExec(user)) return { authKind: 'exec', credentialSource: 'sealed' };
  if (user['auth-provider']) {
    return {
      authKind: 'auth-provider',
      credentialSource: 'linked',
      credentialNote:
        'Its tool rewrites a refresh token into the kubeconfig, so the file is re-read on connect.'
    };
  }
  const token = asStr(user.token);
  if (token) {
    const exp = jwtExpiry(token);
    if (exp !== undefined && exp * 1000 - now < SHORT_LIVED_TOKEN_MS) {
      return {
        authKind: 'token',
        credentialSource: 'linked',
        credentialNote:
          exp * 1000 <= now
            ? 'This token has expired, so the file is re-read on connect.'
            : 'This token expires within days, so the file is re-read on connect.'
      };
    }
    return { authKind: 'token', credentialSource: 'sealed' };
  }
  if (asStr(user.tokenFile)) {
    return {
      authKind: 'token-file',
      credentialSource: 'linked',
      credentialNote: 'The token file is rotated, so it is re-read on connect.'
    };
  }
  if (
    (asStr(user['client-certificate']) || asStr(user['client-certificate-data'])) &&
    (asStr(user['client-key']) || asStr(user['client-key-data']))
  ) {
    return { authKind: 'client-certificate', credentialSource: 'sealed' };
  }
  if (asStr(user.username) && asStr(user.password)) {
    return { authKind: 'basic', credentialSource: 'sealed' };
  }
  return { authKind: 'none', credentialSource: 'sealed' };
}

/** The files a context's cluster and user name instead of embedding, as written. */
function fileRefs(cluster: Obj | undefined, user: Obj | undefined): string[] {
  const refs: string[] = [];
  const pick = (obj: Obj | undefined, key: string, dataKey?: string) => {
    const value = asStr(obj?.[key]);
    if (value && !(dataKey && asStr(obj?.[dataKey]))) refs.push(value);
  };
  pick(cluster, 'certificate-authority', 'certificate-authority-data');
  pick(user, 'client-certificate', 'client-certificate-data');
  pick(user, 'client-key', 'client-key-data');
  pick(user, 'tokenFile');
  return refs;
}

function hostnameOf(serverUrl: string): string {
  try {
    return new URL(serverUrl).hostname;
  } catch {
    return '';
  }
}

export interface DescribeOptions {
  /** True for a kubeconfig the user chose from disk; false for pasted text. */
  fromFile: boolean;
  /** The directory a file's relative references resolve against. */
  baseDir?: string;
  /** The home directory `~` means; this device's, unless a test says otherwise. */
  home?: string;
  now?: number;
}

/** Every context of a kubeconfig, without its credentials. */
export function describeContexts(doc: RawKubeconfig, opts: DescribeOptions): KubeContextInfo[] {
  const now = opts.now ?? Date.now();
  const current = asStr(doc['current-context']);
  return asList<Named & { context?: Obj }>(doc.contexts)
    .filter(c => asStr(c?.name))
    .map(entry => {
      const ctx = asObj(entry.context);
      const clusterName = asStr(ctx?.cluster) ?? '';
      const userName = asStr(ctx?.user) ?? '';
      const cluster = asObj(findNamed(doc.clusters, clusterName)?.cluster);
      const user = asObj(findNamed(doc.users, userName)?.user);
      const serverUrl = asStr(cluster?.server) ?? '';
      const credentials = classifyCredentials(user, now);
      const exec = describeExec(user, opts);
      return {
        contextName: entry.name,
        clusterName,
        userName,
        serverUrl,
        namespace: asStr(ctx?.namespace),
        authKind: credentials.authKind,
        ...(exec ? { exec: { command: exec.command, args: exec.args, hash: exec.hash } } : {}),
        insecureSkipTlsVerify: cluster?.['insecure-skip-tls-verify'] === true,
        loopback: isLoopbackHost(hostnameOf(serverUrl)),
        isCurrent: entry.name === current,
        // A pasted kubeconfig has no file to link to.
        credentialSource: opts.fromFile ? credentials.credentialSource : 'sealed',
        ...(opts.fromFile && credentials.credentialNote
          ? { credentialNote: credentials.credentialNote }
          : {}),
        referencedFiles: opts.fromFile
          ? fileRefs(cluster, user).map(ref => resolveRef(ref, opts.baseDir))
          : []
      };
    });
}

function resolveRef(ref: string, baseDir: string | undefined, home = homedir()): string {
  if (ref === '~' || ref.startsWith('~/')) return join(home, ref.slice(1));
  return isAbsolute(ref) || !baseDir ? ref : resolve(baseDir, ref);
}

// ── Minimising ──────────────────────────────

export interface MinimalConfig {
  /** A standalone kubeconfig for one context, with every file reference inlined. */
  yaml: string;
  exec?: KubeExecPlugin;
  /** Things the user should know, such as a token file that was read once. */
  warnings: string[];
}

const b64 = (data: Buffer) => data.toString('base64');

/**
 * The part of `doc` that one context needs, as a kubeconfig of its own.
 *
 * Throws, without reading anything, when `fromFile` is false and the context names a file.
 */
export function buildMinimalConfig(
  doc: RawKubeconfig,
  contextName: string,
  opts: DescribeOptions,
  files: Pick<KubeconfigFiles, 'readFile' | 'home'> = realFiles
): MinimalConfig {
  const entry = findNamed(doc.contexts, contextName);
  const ctx = asObj(entry?.context);
  if (!entry || !ctx) throw new Error(`The kubeconfig has no context named "${contextName}".`);
  const clusterName = asStr(ctx.cluster);
  const userName = asStr(ctx.user);
  const clusterEntry = findNamed(doc.clusters, clusterName);
  if (!clusterEntry || !asObj(clusterEntry.cluster)) {
    throw new Error(
      `Context "${contextName}" names the cluster "${clusterName ?? ''}", which is not defined.`
    );
  }
  const userEntry = userName ? findNamed(doc.users, userName) : undefined;
  if (userName && !userEntry) {
    throw new Error(`Context "${contextName}" names the user "${userName}", which is not defined.`);
  }

  const cluster: Obj = { ...asObj(clusterEntry.cluster) };
  const user: Obj = userEntry ? { ...asObj(userEntry.user) } : {};
  const warnings: string[] = [];

  const refs = fileRefs(cluster, user);
  if (refs.length > 0 && !opts.fromFile) {
    throw new Error(
      `A pasted kubeconfig has to embed its credentials, but this one names files (${refs.join(', ')}). ` +
        'Choose the file instead, or paste a kubeconfig with the certificates and tokens inline.'
    );
  }

  const inline = (
    target: Obj,
    pathKey: string,
    dataKey: string | null,
    label: string,
    asText = false
  ) => {
    const ref = asStr(target[pathKey]);
    if (!ref) return;
    delete target[pathKey];
    if (dataKey && asStr(target[dataKey])) return;
    const path = resolveRef(ref, opts.baseDir, files.home);
    let data: Buffer;
    try {
      data = files.readFile(path);
    } catch (err) {
      throw new Error(`Could not read the ${label} ${path}: ${errorMessage(err)}`);
    }
    if (asText) target.token = data.toString('utf8').trim();
    else if (dataKey) target[dataKey] = b64(data);
  };

  inline(cluster, 'certificate-authority', 'certificate-authority-data', 'certificate authority');
  inline(user, 'client-certificate', 'client-certificate-data', 'client certificate');
  inline(user, 'client-key', 'client-key-data', 'client key');
  if (asStr(user.tokenFile)) {
    inline(user, 'tokenFile', null, 'token file', true);
    warnings.push('The token was read from its file once; it will go stale if the file rotates.');
  }

  const exec = describeExec(user, { ...opts, home: files.home });
  const execObj = asObj(user.exec);
  if (exec && execObj && exec.command !== execObj.command) {
    // Copied, not edited in place: `user` is a shallow copy and `exec` still belongs to `doc`,
    // which an import session reuses for the user's next context.
    user.exec = { ...execObj, command: exec.command };
  }

  const minimal = {
    apiVersion: 'v1',
    kind: 'Config',
    clusters: [{ name: clusterEntry.name, cluster }],
    users: userEntry ? [{ name: userEntry.name, user }] : [],
    contexts: [{ name: entry.name, context: { ...ctx } }],
    'current-context': entry.name
  };
  return { yaml: stringify(minimal), exec: describeExec(user), warnings };
}

/** The first context of a minimal kubeconfig, described: how a saved cluster is shown. */
export function describeMinimal(yamlText: string): KubeContextInfo {
  const doc = parseKubeconfig(yamlText);
  const [info] = describeContexts(doc, { fromFile: false });
  if (!info) throw new Error('The saved kubeconfig has no context.');
  return info;
}

// ── Finding kubeconfigs on this machine ─────

const KUBE_FILE_EXTENSIONS = new Set(['.yaml', '.yml', '.conf', '.config', '.kubeconfig']);
const SKIPPED_NAMES = new Set(['cache', 'http-cache', 'schema']);

/**
 * Kubeconfigs on this machine: the files `$KUBECONFIG` names, `~/.kube/config`, and
 * kubeconfig-looking files in `~/.kube` (one level into `configs` and `config.d`).
 * Each is read once and kept only if it parses and has a context.
 */
export function detectLocalKubeconfigs(files: KubeconfigFiles = realFiles): KubeLocalConfig[] {
  const found: KubeLocalConfig[] = [];
  const seen = new Set<string>();
  const kubeDir = join(files.home, '.kube');

  const add = (path: string) => {
    const full = resolve(path);
    if (seen.has(full) || !files.isFile(full)) return;
    seen.add(full);
    try {
      const doc = parseKubeconfig(files.readFile(full, MAX_CONFIG_BYTES).toString('utf8'));
      const contextCount = describeContexts(doc, { fromFile: true, baseDir: dirname(full) }).length;
      if (contextCount > 0) {
        found.push({ path: full, label: toStoredKeyPath(full, files.home), contextCount });
      }
    } catch {
      // not a kubeconfig
    }
  };

  for (const part of (files.env.KUBECONFIG ?? '').split(delimiter)) {
    if (part.trim()) add(resolveKeyPath(part.trim(), files.home));
  }
  add(join(kubeDir, 'config'));

  for (const entry of files.listDir(kubeDir)) {
    if (entry.startsWith('.') || SKIPPED_NAMES.has(entry)) continue;
    const full = join(kubeDir, entry);
    if (['configs', 'config.d'].includes(entry)) {
      for (const inner of files.listDir(full)) {
        if (!inner.startsWith('.')) add(join(full, inner));
      }
      continue;
    }
    const ext = entry.slice(entry.lastIndexOf('.')).toLowerCase();
    if (KUBE_FILE_EXTENSIONS.has(ext) || basename(entry).startsWith('config')) add(full);
  }
  return found;
}

/** A kubeconfig the user chose on disk. `path` is absolute; `baseDir` is where its relative references resolve. */
export interface KubeconfigFile {
  path: string;
  baseDir: string;
  text: string;
}

/** Read a kubeconfig from disk: `~` expanded, a regular file, and no larger than a kubeconfig can be. */
export function readKubeconfigFile(
  stored: string,
  files: Pick<KubeconfigFiles, 'readFile' | 'home'> = realFiles
): KubeconfigFile {
  const path = resolve(resolveKeyPath(stored, files.home));
  let data: Buffer;
  try {
    data = files.readFile(path, MAX_CONFIG_BYTES);
  } catch (err) {
    throw new Error(`Could not read ${path}: ${errorMessage(err)}`);
  }
  return { path, baseDir: dirname(path), text: data.toString('utf8') };
}
