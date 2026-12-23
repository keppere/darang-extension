import { execFile } from 'node:child_process';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  type Dirent,
  accessSync,
  chmodSync,
  constants,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync
} from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import { join } from 'node:path';
import type { KubectlInstallCommand, KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { errorMessage } from '@shared/utils/errors';

export const KUBECTL_DOWNLOAD_HOSTS = ['dl.k8s.io', 'cdn.dl.k8s.io'] as const;
export const MAX_KUBECTL_DOWNLOAD_BYTES = 200 * 1024 * 1024; // 200 MB
export const MAX_REDIRECTS = 5;

export interface KubectlTarget {
  os: 'linux' | 'darwin' | 'windows';
  arch: 'amd64' | 'arm64';
  file: 'kubectl' | 'kubectl.exe';
}

/**
 * Maps the platform and architecture to official kubectl release target details.
 * Returns undefined for unsupported targets (e.g. Windows ARM, FreeBSD, 32-bit).
 */
export function kubectlTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): KubectlTarget | undefined {
  let targetArch: 'amd64' | 'arm64' | undefined;
  if (arch === 'x64' || arch === 'amd64') targetArch = 'amd64';
  else if (arch === 'arm64') targetArch = 'arm64';

  if (!targetArch) return undefined;

  if (platform === 'linux') {
    return { os: 'linux', arch: targetArch, file: 'kubectl' };
  }
  if (platform === 'darwin') {
    return { os: 'darwin', arch: targetArch, file: 'kubectl' };
  }
  if (platform === 'win32') {
    // Windows ARM is not supported for official kubectl binary download
    if (targetArch === 'amd64') {
      return { os: 'windows', arch: 'amd64', file: 'kubectl.exe' };
    }
    return undefined;
  }
  return undefined;
}

/** Validate kubectl release version string format, e.g. v1.31.2. */
export function isValidKubectlVersion(version: string): boolean {
  return /^v\d+\.\d+\.\d+$/.test(version);
}

/** Build the official download URLs for a version and target. */
export function downloadUrls(
  version: string,
  target: KubectlTarget,
  baseUrl = 'https://dl.k8s.io'
): { binaryUrl: string; sha256Url: string } {
  if (!isValidKubectlVersion(version)) {
    throw new Error(`Invalid kubectl version: ${version}`);
  }
  const binaryUrl = `${baseUrl}/release/${version}/bin/${target.os}/${target.arch}/${target.file}`;
  return {
    binaryUrl,
    sha256Url: `${binaryUrl}.sha256`
  };
}

/** Fixed per-platform install commands for manual setup in terminal. */
export function installCommands(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): KubectlInstallCommand[] {
  const targetArch = arch === 'arm64' ? 'arm64' : 'amd64';

  if (platform === 'darwin') {
    return [
      {
        id: 'brew',
        label: 'Homebrew',
        shell: 'bash',
        command: 'brew install kubectl',
        needsAdmin: false
      },
      {
        id: 'curl-user',
        label: 'Download to ~/.local/bin',
        shell: 'bash',
        command: `mkdir -p ~/.local/bin && curl -fLo ~/.local/bin/kubectl "https://dl.k8s.io/release/$(curl -fsSL https://dl.k8s.io/release/stable.txt)/bin/darwin/${targetArch}/kubectl" && chmod +x ~/.local/bin/kubectl`,
        needsAdmin: false
      }
    ];
  }

  if (platform === 'linux') {
    return [
      {
        id: 'snap',
        label: 'Snap',
        shell: 'bash',
        command: 'sudo snap install kubectl --classic',
        needsAdmin: true
      },
      {
        id: 'curl-user',
        label: 'Download to ~/.local/bin',
        shell: 'bash',
        command: `mkdir -p ~/.local/bin && curl -fLo ~/.local/bin/kubectl "https://dl.k8s.io/release/$(curl -fsSL https://dl.k8s.io/release/stable.txt)/bin/linux/${targetArch}/kubectl" && chmod +x ~/.local/bin/kubectl`,
        needsAdmin: false
      },
      {
        id: 'curl-sudo',
        label: 'Install to /usr/local/bin (sudo)',
        shell: 'bash',
        command: `d=$(mktemp -d) && curl -fsSL "https://dl.k8s.io/release/$(curl -fsSL https://dl.k8s.io/release/stable.txt)/bin/linux/${targetArch}/kubectl" -o "$d/kubectl" && sudo install -m 0755 "$d/kubectl" /usr/local/bin/kubectl; rm -rf "$d"`,
        needsAdmin: true
      }
    ];
  }

  if (platform === 'win32') {
    return [
      {
        id: 'winget',
        label: 'winget',
        shell: 'powershell',
        command: 'winget install -e --id Kubernetes.kubectl',
        needsAdmin: false
      },
      {
        id: 'choco',
        label: 'Chocolatey',
        shell: 'powershell',
        command: 'choco install kubernetes-cli -y',
        needsAdmin: true
      },
      {
        id: 'scoop',
        label: 'Scoop',
        shell: 'powershell',
        command: 'scoop install kubectl',
        needsAdmin: false
      },
      {
        id: 'ps-download',
        label: 'PowerShell Download',
        shell: 'powershell',
        command: `New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\\.local\\bin" | Out-Null; Invoke-WebRequest -Uri "https://dl.k8s.io/release/$((Invoke-WebRequest -Uri https://dl.k8s.io/release/stable.txt -UseBasicParsing).Content.Trim())/bin/windows/${targetArch}/kubectl.exe" -OutFile "$env:USERPROFILE\\.local\\bin\\kubectl.exe"`,
        needsAdmin: false
      }
    ];
  }

  return [];
}

/** Check if semver version string matches ^v?(\d+)\.(\d+)\.(\d+)$ */
interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  raw: string;
}

function parseSemver(v: string): ParsedVersion | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    raw: v
  };
}

function compareSemverDesc(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) return b.major - a.major;
  if (a.minor !== b.minor) return b.minor - a.minor;
  return b.patch - a.patch;
}

/**
 * Returns info on the newest installed managed kubectl binary, or undefined.
 */
export function managedKubectlInfo(root: string): { version: string; path: string } | undefined {
  if (!root || !existsSync(root)) return undefined;
  let entries: Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return undefined;
  }

  const versions: ParsedVersion[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const parsed = parseSemver(entry.name);
      if (parsed) versions.push(parsed);
    }
  }

  versions.sort(compareSemverDesc);
  const binaryName = process.platform === 'win32' ? 'kubectl.exe' : 'kubectl';

  for (const ver of versions) {
    const candidate = join(root, ver.raw, binaryName);
    try {
      accessSync(candidate, constants.X_OK);
      return { version: ver.raw, path: candidate };
    } catch {
      // not executable or not present, try next
    }
  }

  return undefined;
}

/**
 * Returns the path to the newest installed managed kubectl binary, or undefined.
 */
export function managedKubectlPath(root: string): string | undefined {
  return managedKubectlInfo(root)?.path;
}

export function cleanupManagedKubectl(root: string, keepVersion?: string): void {
  try {
    if (!existsSync(root)) return;
    const entries = readdirSync(root, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(root, entry.name);
      if (entry.isDirectory()) {
        if (/^v?\d+\.\d+\.\d+$/.test(entry.name) && entry.name !== keepVersion) {
          rmSync(full, { recursive: true, force: true });
        }
      } else if (entry.isFile()) {
        if (entry.name.startsWith('.tmp-') || entry.name.startsWith('tmp-')) {
          rmSync(full, { force: true });
        }
      }
    }
  } catch {
    // best-effort cleanup
  }
}

function timingSafeHexCompare(a: string, b: string): boolean {
  if (a.length !== 64 || b.length !== 64) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

export interface KubectlProgress {
  phase: 'version' | 'download' | 'verify' | 'check';
  received: number;
  total: number;
}

export interface InstallManagedOptions {
  root: string;
  platform?: NodeJS.Platform;
  arch?: string;
  baseUrl?: string;
  hostAllowlist?: readonly string[];
  allowHttp?: boolean;
  allowHttpRedirect?: boolean;
  maxBytes?: number;
  signal?: AbortSignal;
  onProgress?: (progress: KubectlProgress) => void;
  execFile?: typeof execFile;
}

interface FetchOptions {
  hostAllowlist?: readonly string[];
  allowHttp?: boolean;
  allowHttpRedirect?: boolean;
  maxBytes?: number;
  signal?: AbortSignal;
  redirectCount?: number;
}

function fetchStream(
  urlStr: string,
  options: FetchOptions
): Promise<{ response: http.IncomingMessage; totalBytes: number }> {
  const redirectCount = options.redirectCount ?? 0;
  const parsed = new URL(urlStr);

  const isRedirect = redirectCount > 0;
  const protocolAllowed = isRedirect
    ? options.allowHttpRedirect
      ? parsed.protocol === 'https:' || parsed.protocol === 'http:'
      : parsed.protocol === 'https:'
    : options.allowHttp
      ? parsed.protocol === 'https:' || parsed.protocol === 'http:'
      : parsed.protocol === 'https:';

  if (!protocolAllowed) {
    if (isRedirect && parsed.protocol === 'http:') {
      return Promise.reject(new Error(`Redirect to http: is not allowed: ${urlStr}`));
    }
    return Promise.reject(new Error(`HTTPS is required: ${urlStr}`));
  }

  const allowedHosts: readonly string[] = options.hostAllowlist ?? KUBECTL_DOWNLOAD_HOSTS;
  if (!allowedHosts.includes(parsed.hostname)) {
    return Promise.reject(
      new Error(`dl.k8s.io redirected to ${parsed.hostname}, which is not allowed`)
    );
  }

  if (redirectCount > MAX_REDIRECTS) {
    return Promise.reject(new Error('Too many redirects (maximum 5)'));
  }

  const client = parsed.protocol === 'http:' ? http : https;

  return new Promise<{ response: http.IncomingMessage; totalBytes: number }>((resolve, reject) => {
    if (options.signal?.aborted) {
      return reject(new Error('Installation cancelled'));
    }

    const req = client.get(parsed, res => {
      if (
        res.statusCode &&
        [301, 302, 303, 307, 308].includes(res.statusCode) &&
        res.headers.location
      ) {
        res.resume();
        if (redirectCount >= MAX_REDIRECTS) {
          return reject(new Error('Too many redirects (maximum 5)'));
        }
        const nextUrl = new URL(res.headers.location, parsed);
        const nextProtocolAllowed = options.allowHttpRedirect
          ? nextUrl.protocol === 'https:' || nextUrl.protocol === 'http:'
          : nextUrl.protocol === 'https:';

        if (!nextProtocolAllowed) {
          return reject(new Error(`Redirect to http: is not allowed: ${nextUrl.toString()}`));
        }
        if (!allowedHosts.includes(nextUrl.hostname)) {
          return reject(
            new Error(`dl.k8s.io redirected to ${nextUrl.hostname}, which is not allowed`)
          );
        }
        fetchStream(nextUrl.toString(), {
          ...options,
          redirectCount: redirectCount + 1
        }).then(resolve, reject);
        return;
      }

      if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
        res.resume();
        return reject(new Error(`Could not reach ${parsed.hostname}: HTTP ${res.statusCode}`));
      }

      const maxBytes = options.maxBytes ?? MAX_KUBECTL_DOWNLOAD_BYTES;
      const cl = res.headers['content-length'];
      const totalBytes = cl ? parseInt(cl, 10) : 0;
      if (totalBytes > maxBytes) {
        res.resume();
        return reject(new Error(`Download size exceeds 200 MB limit (${totalBytes} bytes)`));
      }

      resolve({ response: res, totalBytes });
    });

    const onAbort = () => {
      req.destroy();
      reject(new Error('Installation cancelled'));
    };
    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('error', err => {
      if (options.signal?.aborted) {
        return reject(new Error('Installation cancelled'));
      }
      reject(new Error(`Could not reach ${parsed.hostname}: ${err.message}`));
    });
  });
}

async function fetchText(urlStr: string, options: FetchOptions): Promise<string> {
  const { response } = await fetchStream(urlStr, options);
  const maxBytes = options.maxBytes ?? 64 * 1024;
  return new Promise<string>((resolve, reject) => {
    let text = '';
    let bytes = 0;
    response.setEncoding('utf8');
    response.on('data', chunk => {
      bytes += Buffer.byteLength(chunk, 'utf8');
      if (bytes > maxBytes) {
        response.destroy();
        return reject(new Error('Response too large'));
      }
      text += chunk;
    });
    response.on('end', () => resolve(text));
    response.on('error', reject);
  });
}

/**
 * Downloads, verifies and installs the official kubectl binary into `<root>/<version>/<file>`.
 */
export async function installManaged(
  options: InstallManagedOptions
): Promise<{ version: string; path: string }> {
  const target = kubectlTarget(options.platform, options.arch);
  if (!target) {
    throw new Error('kubectl download is not supported for this platform/architecture.');
  }

  mkdirSync(options.root, { recursive: true });

  const baseUrl = options.baseUrl ?? 'https://dl.k8s.io';
  const fetchOpts: FetchOptions = {
    baseUrl: options.baseUrl,
    hostAllowlist: options.hostAllowlist,
    allowHttp: options.allowHttp,
    allowHttpRedirect: options.allowHttpRedirect,
    maxBytes: options.maxBytes,
    signal: options.signal
  } as FetchOptions;

  options.onProgress?.({ phase: 'version', received: 0, total: 0 });

  // 1. Fetch stable version
  const stableVersionRaw = await fetchText(`${baseUrl}/release/stable.txt`, fetchOpts);
  const version = stableVersionRaw.trim();
  if (!isValidKubectlVersion(version)) {
    throw new Error(`Invalid version format from stable.txt: "${version}"`);
  }

  const { binaryUrl, sha256Url } = downloadUrls(version, target, baseUrl);

  // 2. Fetch expected SHA256
  const sha256Raw = await fetchText(sha256Url, fetchOpts);
  const expectedSha256 = sha256Raw.trim().slice(0, 64).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expectedSha256)) {
    throw new Error('Invalid checksum format in .sha256 file');
  }

  // 3. Download binary to temp file while computing SHA256
  // The binary is run once from here before it is moved: Windows will only start a file that ends in `.exe`.
  const tempPath = join(
    options.root,
    `.tmp-kubectl-${randomUUID()}${target.file.endsWith('.exe') ? '.exe' : ''}`
  );

  try {
    options.onProgress?.({ phase: 'download', received: 0, total: 0 });
    const { response, totalBytes } = await fetchStream(binaryUrl, fetchOpts);

    await new Promise<void>((resolve, reject) => {
      const writeStream = createWriteStream(tempPath);
      const hash = createHash('sha256');
      let receivedBytes = 0;
      const maxBytes = options.maxBytes ?? MAX_KUBECTL_DOWNLOAD_BYTES;

      const cleanupAndReject = (err: Error) => {
        response.destroy();
        writeStream.destroy();
        reject(err);
      };

      if (options.signal) {
        options.signal.addEventListener(
          'abort',
          () => cleanupAndReject(new Error('Installation cancelled')),
          { once: true }
        );
      }

      response.on('data', chunk => {
        receivedBytes += chunk.length;
        if (receivedBytes > maxBytes) {
          return cleanupAndReject(new Error('Download size exceeded 200 MB limit'));
        }
        hash.update(chunk);
        writeStream.write(chunk);
        options.onProgress?.({
          phase: 'download',
          received: receivedBytes,
          total: totalBytes || receivedBytes
        });
      });

      response.on('end', () => {
        writeStream.end(() => {
          const computed = hash.digest('hex');
          options.onProgress?.({ phase: 'verify', received: 0, total: 0 });
          if (!timingSafeHexCompare(computed, expectedSha256)) {
            return reject(new Error('Checksum did not match'));
          }
          resolve();
        });
      });

      response.on('error', cleanupAndReject);
      writeStream.on('error', cleanupAndReject);
    });

    // 4. chmod 0o755 on POSIX
    if (process.platform !== 'win32') {
      chmodSync(tempPath, 0o755);
    }

    // 5. Test execution check
    options.onProgress?.({ phase: 'check', received: 0, total: 0 });
    const runExec = options.execFile ?? execFile;
    await new Promise<void>((resolve, reject) => {
      runExec(
        tempPath,
        ['version', '--client', '-o', 'json'],
        { timeout: 15_000, windowsHide: true },
        (err, stdout, stderr) => {
          if (err) {
            const extra = stderr ? ` (${stderr.trim()})` : '';
            return reject(
              new Error(`Downloaded kubectl binary failed to run: ${err.message}${extra}`)
            );
          }
          resolve();
        }
      );
    });

    // 6. Rename into <root>/<version>/<file>
    const destDir = join(options.root, version);
    mkdirSync(destDir, { recursive: true });
    const destPath = join(destDir, target.file);
    renameSync(tempPath, destPath);

    // 7. Cleanup old versions and temp files
    cleanupManagedKubectl(options.root, version);

    return { version, path: destPath };
  } catch (err) {
    try {
      if (existsSync(tempPath)) {
        rmSync(tempPath, { force: true });
      }
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Manages active kubectl downloads and installations for the Electron application.
 */
export class KubectlInstaller {
  private currentRun?: {
    streamId: string;
    ownerId: number;
    cancel: () => void;
  };

  constructor(private readonly deliver: (ownerId: number, event: KubeStreamEvent) => void) {}

  isRunning(): boolean {
    return !!this.currentRun;
  }

  start(ownerId: number, options: InstallManagedOptions): string {
    if (this.currentRun) {
      throw new Error('A kubectl installation is already in progress.');
    }
    const streamId = randomUUID();
    const abortController = new AbortController();
    let cancelled = false;

    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      abortController.abort();
    };

    this.currentRun = { streamId, ownerId, cancel };

    const send = (event: KubeStreamEvent) => {
      try {
        this.deliver(ownerId, event);
      } catch {
        // window destroyed
      }
    };

    void (async () => {
      try {
        await installManaged({
          ...options,
          signal: abortController.signal,
          onProgress: progress => {
            if (cancelled) return;
            send({
              id: '',
              streamId,
              kind: 'data',
              data: JSON.stringify(progress) + '\n'
            });
          }
        });
        if (!cancelled) {
          send({ id: '', streamId, kind: 'end' });
        }
      } catch (err) {
        if (cancelled) {
          send({ id: '', streamId, kind: 'end', reason: 'Installation cancelled' });
        } else {
          const reason = errorMessage(err);
          send({ id: '', streamId, kind: 'end', reason });
        }
      } finally {
        if (this.currentRun?.streamId === streamId) {
          this.currentRun = undefined;
        }
      }
    })();

    return streamId;
  }

  cancel(ownerId: number, streamId: string): void {
    if (this.currentRun?.streamId === streamId && this.currentRun.ownerId === ownerId) {
      this.currentRun.cancel();
    }
  }

  dropOwner(ownerId: number): void {
    if (this.currentRun?.ownerId === ownerId) {
      this.currentRun.cancel();
    }
  }
}
