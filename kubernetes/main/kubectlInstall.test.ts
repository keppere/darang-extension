import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';

/** The callback `execFile` takes, which the stand-ins call with what the binary printed. */
type ExecCallback = (error: Error | null, stdout: string, stderr: string) => void;
import {
  KubectlInstaller,
  downloadUrls,
  installCommands,
  installManaged,
  isValidKubectlVersion,
  kubectlTarget,
  managedKubectlInfo,
  managedKubectlPath,
  type KubectlTarget
} from './kubectlInstall';

function createTestServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ server: http.Server; baseUrl: string; close: () => Promise<void> }> {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      const baseUrl = `http://127.0.0.1:${port}`;
      const close = () => new Promise<void>(res => server.close(() => res()));
      resolve({ server, baseUrl, close });
    });
  });
}

describe('kubectlTarget', () => {
  it('maps all supported OS and architecture pairs', () => {
    expect(kubectlTarget('linux', 'x64')).toEqual({
      os: 'linux',
      arch: 'amd64',
      file: 'kubectl'
    });
    expect(kubectlTarget('linux', 'amd64')).toEqual({
      os: 'linux',
      arch: 'amd64',
      file: 'kubectl'
    });
    expect(kubectlTarget('linux', 'arm64')).toEqual({
      os: 'linux',
      arch: 'arm64',
      file: 'kubectl'
    });
    expect(kubectlTarget('darwin', 'x64')).toEqual({
      os: 'darwin',
      arch: 'amd64',
      file: 'kubectl'
    });
    expect(kubectlTarget('darwin', 'arm64')).toEqual({
      os: 'darwin',
      arch: 'arm64',
      file: 'kubectl'
    });
    expect(kubectlTarget('win32', 'x64')).toEqual({
      os: 'windows',
      arch: 'amd64',
      file: 'kubectl.exe'
    });
  });

  it('rejects unsupported OS and architecture combinations', () => {
    expect(kubectlTarget('win32', 'arm64')).toBeUndefined();
    expect(kubectlTarget('freebsd', 'x64')).toBeUndefined();
    expect(kubectlTarget('linux', 'ia32')).toBeUndefined();
    expect(kubectlTarget('linux', 's390x')).toBeUndefined();
    expect(kubectlTarget('aix' as NodeJS.Platform, 'ppc')).toBeUndefined();
  });
});

describe('isValidKubectlVersion', () => {
  it('accepts strictly valid semver strings with leading v', () => {
    expect(isValidKubectlVersion('v1.31.0')).toBe(true);
    expect(isValidKubectlVersion('v1.30.2')).toBe(true);
    expect(isValidKubectlVersion('v1.0.0')).toBe(true);
  });

  it('rejects incomplete, malformed, or malicious version strings', () => {
    expect(isValidKubectlVersion('v1.2')).toBe(false);
    expect(isValidKubectlVersion('../x')).toBe(false);
    expect(isValidKubectlVersion('1.30.0')).toBe(false);
    expect(isValidKubectlVersion('v1.30.0-beta.1')).toBe(false);
    expect(isValidKubectlVersion('v1.30.0/bin')).toBe(false);
    expect(isValidKubectlVersion('v1.30.0; rm -rf /')).toBe(false);
    expect(isValidKubectlVersion('')).toBe(false);
  });
});

describe('downloadUrls', () => {
  const target: KubectlTarget = { os: 'linux', arch: 'amd64', file: 'kubectl' };

  it('builds official release URLs by default', () => {
    const urls = downloadUrls('v1.31.0', target);
    expect(urls.binaryUrl).toBe('https://dl.k8s.io/release/v1.31.0/bin/linux/amd64/kubectl');
    expect(urls.sha256Url).toBe('https://dl.k8s.io/release/v1.31.0/bin/linux/amd64/kubectl.sha256');
  });

  it('respects custom baseUrl', () => {
    const urls = downloadUrls('v1.31.0', target, 'http://127.0.0.1:8080');
    expect(urls.binaryUrl).toBe('http://127.0.0.1:8080/release/v1.31.0/bin/linux/amd64/kubectl');
    expect(urls.sha256Url).toBe(
      'http://127.0.0.1:8080/release/v1.31.0/bin/linux/amd64/kubectl.sha256'
    );
  });

  it('throws on invalid version string', () => {
    expect(() => downloadUrls('v1.2', target)).toThrow(/Invalid kubectl version/);
    expect(() => downloadUrls('../x', target)).toThrow(/Invalid kubectl version/);
  });
});

describe('installCommands', () => {
  it('provides unique IDs and one-line commands for each platform', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const commands = installCommands(platform, 'x64');
      expect(commands.length).toBeGreaterThan(0);
      const ids = commands.map(c => c.id);
      expect(new Set(ids).size).toBe(ids.length);

      for (const cmd of commands) {
        expect(cmd.command).not.toContain('\n');
        expect(cmd.command.trim().length).toBeGreaterThan(0);
        if (cmd.needsAdmin) {
          const ok = cmd.command.includes('sudo') || cmd.id === 'choco';
          expect(ok).toBe(true);
        }
      }
    }
  });

  it('interpolates architecture into curl commands', () => {
    const linuxArm = installCommands('linux', 'arm64');
    const userArm = linuxArm.find(c => c.id === 'curl-user');
    expect(userArm?.command).toContain('bin/linux/arm64/kubectl');

    const darwinAmd = installCommands('darwin', 'x64');
    const darwinUser = darwinAmd.find(c => c.id === 'curl-user');
    expect(darwinUser?.command).toContain('bin/darwin/amd64/kubectl');
  });

  it('returns empty array for unknown platform', () => {
    expect(installCommands('freebsd' as NodeJS.Platform, 'x64')).toEqual([]);
  });
});

describe('managedKubectlPath and managedKubectlInfo', () => {
  let root: string;
  const binaryName = process.platform === 'win32' ? 'kubectl.exe' : 'kubectl';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'darang-managed-test-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('returns undefined when root does not exist or has no versions', () => {
    expect(managedKubectlPath(join(root, 'nonexistent'))).toBeUndefined();
    expect(managedKubectlPath(root)).toBeUndefined();
  });

  it('picks the newest semver installed version', () => {
    const v1 = join(root, 'v1.28.0');
    const v2 = join(root, 'v1.30.2');
    const v3 = join(root, 'v1.30.10');
    const ignored = join(root, 'not-a-version');

    for (const dir of [v1, v2, v3, ignored]) {
      mkdirSync(dir, { recursive: true });
      const bin = join(dir, binaryName);
      writeFileSync(bin, '#!/bin/sh\n');
      chmodSync(bin, 0o755);
    }

    const info = managedKubectlInfo(root);
    expect(info).toEqual({
      version: 'v1.30.10',
      path: join(v3, binaryName)
    });
    expect(managedKubectlPath(root)).toBe(join(v3, binaryName));
  });

  it('skips version folders whose binary is missing or not executable', () => {
    const v1 = join(root, 'v1.28.0');
    const v2 = join(root, 'v1.30.0');
    mkdirSync(v1, { recursive: true });
    mkdirSync(v2, { recursive: true });

    // v1.30.0 has no binary
    const bin1 = join(v1, binaryName);
    writeFileSync(bin1, '#!/bin/sh\n');
    chmodSync(bin1, 0o755);

    expect(managedKubectlPath(root)).toBe(bin1);
  });
});

describe('installManaged', () => {
  let root: string;
  let serverInfo: { server: http.Server; baseUrl: string; close: () => Promise<void> } | undefined;
  const binaryName = process.platform === 'win32' ? 'kubectl.exe' : 'kubectl';
  const dummyBinaryContent = '#!/bin/sh\necho \'{"clientVersion":{}}\'\n';
  const dummySha256 = createHash('sha256').update(dummyBinaryContent).digest('hex');

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'darang-install-test-'));
  });

  afterEach(async () => {
    if (serverInfo) {
      await serverInfo.close();
      serverInfo = undefined;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it('downloads, verifies and installs into root/<version>/ removing old versions', async () => {
    // Setup older version and temp file
    const oldDir = join(root, 'v1.28.0');
    mkdirSync(oldDir, { recursive: true });
    writeFileSync(join(oldDir, binaryName), 'old');
    writeFileSync(join(root, '.tmp-old'), 'temp');

    serverInfo = await createTestServer((req, res) => {
      if (req.url === '/release/stable.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('v1.31.0\n');
      } else if (req.url?.endsWith('.sha256')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(`${dummySha256}  kubectl\n`);
      } else if (req.url?.includes('/bin/')) {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(Buffer.byteLength(dummyBinaryContent))
        });
        res.end(dummyBinaryContent);
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    const execFileMock = vi.fn(
      (_file: string, _args: string[], _opts: unknown, cb: ExecCallback) => {
        cb(null, '{"clientVersion":{}}', '');
      }
    );

    const progressPhases: string[] = [];
    const result = await installManaged({
      root,
      baseUrl: serverInfo.baseUrl,
      hostAllowlist: ['127.0.0.1'],
      allowHttp: true,
      platform: 'linux',
      arch: 'x64',
      execFile: execFileMock as never,
      onProgress: p => progressPhases.push(p.phase)
    });

    expect(result.version).toBe('v1.31.0');
    expect(result.path).toBe(join(root, 'v1.31.0', 'kubectl'));
    expect(existsSync(result.path)).toBe(true);

    // Old version and stray temp file removed
    expect(existsSync(oldDir)).toBe(false);
    expect(existsSync(join(root, '.tmp-old'))).toBe(false);

    // ExecFile verification was run
    expect(execFileMock).toHaveBeenCalledWith(
      expect.stringContaining('.tmp-kubectl-'),
      ['version', '--client', '-o', 'json'],
      expect.any(Object),
      expect.any(Function)
    );

    // Progress phases passed through
    expect(progressPhases).toContain('version');
    expect(progressPhases).toContain('download');
    expect(progressPhases).toContain('verify');
    expect(progressPhases).toContain('check');
  });

  it('runs a Windows download from a file that ends in .exe (Windows will not start any other)', async () => {
    serverInfo = await createTestServer((req, res) => {
      if (req.url === '/release/stable.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('v1.31.0\n');
      } else if (req.url === '/release/v1.31.0/bin/windows/amd64/kubectl.exe.sha256') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(`${dummySha256}\n`);
      } else if (req.url === '/release/v1.31.0/bin/windows/amd64/kubectl.exe') {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(Buffer.byteLength(dummyBinaryContent))
        });
        res.end(dummyBinaryContent);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    const execFileMock = vi.fn(
      (_file: string, _args: string[], _opts: unknown, cb: ExecCallback) => {
        cb(null, '{}', '');
      }
    );
    const result = await installManaged({
      root,
      baseUrl: serverInfo.baseUrl,
      hostAllowlist: ['127.0.0.1'],
      allowHttp: true,
      platform: 'win32',
      arch: 'x64',
      execFile: execFileMock as never
    });
    expect(execFileMock.mock.calls[0][0]).toMatch(/\.tmp-kubectl-[0-9a-f-]+\.exe$/);
    expect(result.path).toBe(join(root, 'v1.31.0', 'kubectl.exe'));
  });

  it('refuses redirect to a host outside the allowlist', async () => {
    serverInfo = await createTestServer((req, res) => {
      if (req.url === '/release/stable.txt') {
        res.writeHead(302, { Location: 'https://attacker.example.com/stable.txt' });
        res.end();
      }
    });

    await expect(
      installManaged({
        root,
        baseUrl: serverInfo.baseUrl,
        hostAllowlist: ['127.0.0.1'],
        allowHttp: true,
        platform: 'linux',
        arch: 'x64'
      })
    ).rejects.toThrow(/dl\.k8s\.io redirected to attacker\.example\.com, which is not allowed/);
  });

  it('refuses redirect to insecure http:', async () => {
    serverInfo = await createTestServer((req, res) => {
      if (req.url === '/release/stable.txt') {
        res.writeHead(302, { Location: `${serverInfo!.baseUrl}/redirected-stable.txt` });
        res.end();
      }
    });

    await expect(
      installManaged({
        root,
        baseUrl: serverInfo.baseUrl,
        hostAllowlist: ['127.0.0.1'],
        allowHttp: true,
        allowHttpRedirect: false,
        platform: 'linux',
        arch: 'x64'
      })
    ).rejects.toThrow(/Redirect to http: is not allowed/);
  });

  it('aborts download when Content-Length exceeds size cap', async () => {
    serverInfo = await createTestServer((req, res) => {
      if (req.url === '/release/stable.txt') {
        res.writeHead(200);
        res.end('v1.31.0');
      } else if (req.url?.endsWith('.sha256')) {
        res.writeHead(200);
        res.end(dummySha256);
      } else {
        res.writeHead(200, {
          'Content-Length': String(200 * 1024 * 1024 + 1)
        });
        res.end();
      }
    });

    await expect(
      installManaged({
        root,
        baseUrl: serverInfo.baseUrl,
        hostAllowlist: ['127.0.0.1'],
        allowHttp: true,
        platform: 'linux',
        arch: 'x64'
      })
    ).rejects.toThrow(/Download size exceeds 200 MB limit/);
  });

  it('aborts download when streamed bytes exceed size cap', async () => {
    serverInfo = await createTestServer((req, res) => {
      if (req.url === '/release/stable.txt') {
        res.writeHead(200);
        res.end('v1.31.0');
      } else if (req.url?.endsWith('.sha256')) {
        res.writeHead(200);
        res.end(dummySha256);
      } else {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.write(Buffer.alloc(250, 'x'));
        res.end();
      }
    });

    await expect(
      installManaged({
        root,
        baseUrl: serverInfo.baseUrl,
        hostAllowlist: ['127.0.0.1'],
        allowHttp: true,
        maxBytes: 100,
        platform: 'linux',
        arch: 'x64'
      })
    ).rejects.toThrow(/Download size exceeded 200 MB limit/);
  });

  it('cleans up temp files and rejects when checksum does not match', async () => {
    serverInfo = await createTestServer((req, res) => {
      if (req.url === '/release/stable.txt') {
        res.writeHead(200);
        res.end('v1.31.0');
      } else if (req.url?.endsWith('.sha256')) {
        // Mismatched checksum
        res.writeHead(200);
        res.end('0'.repeat(64));
      } else {
        res.writeHead(200, { 'Content-Length': String(Buffer.byteLength(dummyBinaryContent)) });
        res.end(dummyBinaryContent);
      }
    });

    await expect(
      installManaged({
        root,
        baseUrl: serverInfo.baseUrl,
        hostAllowlist: ['127.0.0.1'],
        allowHttp: true,
        platform: 'linux',
        arch: 'x64'
      })
    ).rejects.toThrow(/Checksum did not match/);

    const files = readdirSync(root);
    expect(files.filter(f => f.startsWith('.tmp-'))).toHaveLength(0);
    expect(files.filter(f => f.startsWith('v1.'))).toHaveLength(0);
  });

  it('cleans up temp file when client execution check fails', async () => {
    serverInfo = await createTestServer((req, res) => {
      if (req.url === '/release/stable.txt') {
        res.writeHead(200);
        res.end('v1.31.0');
      } else if (req.url?.endsWith('.sha256')) {
        res.writeHead(200);
        res.end(dummySha256);
      } else {
        res.writeHead(200, { 'Content-Length': String(Buffer.byteLength(dummyBinaryContent)) });
        res.end(dummyBinaryContent);
      }
    });

    const failedExec = (_file: string, _args: string[], _opts: unknown, cb: ExecCallback) => {
      cb(new Error('Exec format error'), '', 'Incompatible binary');
    };

    await expect(
      installManaged({
        root,
        baseUrl: serverInfo.baseUrl,
        hostAllowlist: ['127.0.0.1'],
        allowHttp: true,
        platform: 'linux',
        arch: 'x64',
        execFile: failedExec as never
      })
    ).rejects.toThrow(/Downloaded kubectl binary failed to run/);

    const files = readdirSync(root);
    expect(files.filter(f => f.startsWith('.tmp-'))).toHaveLength(0);
    expect(files.filter(f => f.startsWith('v1.'))).toHaveLength(0);
  });
});

describe('KubectlInstaller', () => {
  let root: string;
  let serverInfo: { server: http.Server; baseUrl: string; close: () => Promise<void> } | undefined;
  const dummyBinaryContent = '#!/bin/sh\necho \'{"clientVersion":{}}\'\n';
  const dummySha256 = createHash('sha256').update(dummyBinaryContent).digest('hex');

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'darang-installer-class-test-'));
  });

  afterEach(async () => {
    if (serverInfo) {
      await serverInfo.close();
      serverInfo = undefined;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it('streams progress and end events to the window owner', async () => {
    serverInfo = await createTestServer((req, res) => {
      if (req.url === '/release/stable.txt') {
        res.writeHead(200);
        res.end('v1.31.0');
      } else if (req.url?.endsWith('.sha256')) {
        res.writeHead(200);
        res.end(dummySha256);
      } else {
        res.writeHead(200, { 'Content-Length': String(Buffer.byteLength(dummyBinaryContent)) });
        res.end(dummyBinaryContent);
      }
    });

    const delivered: Array<{ ownerId: number; event: KubeStreamEvent }> = [];
    const installer = new KubectlInstaller((ownerId, event) => {
      delivered.push({ ownerId, event });
    });

    const execFileMock = vi.fn(
      (_file: string, _args: string[], _opts: unknown, cb: ExecCallback) => {
        cb(null, '{"clientVersion":{}}', '');
      }
    );

    const streamId = installer.start(42, {
      root,
      baseUrl: serverInfo.baseUrl,
      hostAllowlist: ['127.0.0.1'],
      allowHttp: true,
      platform: 'linux',
      arch: 'x64',
      execFile: execFileMock as never
    });

    expect(typeof streamId).toBe('string');
    expect(installer.isRunning()).toBe(true);

    // Wait until end frame arrives
    await vi.waitFor(
      () => {
        expect(delivered.some(d => d.event.kind === 'end')).toBe(true);
      },
      { timeout: 5000 }
    );

    expect(installer.isRunning()).toBe(false);

    const endEvent = delivered.find(d => d.event.kind === 'end')?.event;
    expect(endEvent?.kind === 'end' ? endEvent.reason : undefined).toBeUndefined();

    const dataEvents = delivered.filter(d => d.event.kind === 'data');
    expect(dataEvents.length).toBeGreaterThan(0);
    for (const d of dataEvents) {
      expect(d.ownerId).toBe(42);
      expect(d.event.streamId).toBe(streamId);
      const parsed = JSON.parse(d.event.kind === 'data' ? d.event.data : '');
      expect(['version', 'download', 'verify', 'check']).toContain(parsed.phase);
    }
  });

  it('refuses a second install while one runs', async () => {
    serverInfo = await createTestServer((_req, _res) => {
      // never reply to keep it running
    });
    const baseUrl = serverInfo.baseUrl;

    const installer = new KubectlInstaller(() => {});
    installer.start(1, {
      root,
      baseUrl,
      hostAllowlist: ['127.0.0.1'],
      allowHttp: true,
      platform: 'linux',
      arch: 'x64'
    });

    expect(() =>
      installer.start(1, {
        root,
        baseUrl,
        hostAllowlist: ['127.0.0.1'],
        allowHttp: true,
        platform: 'linux',
        arch: 'x64'
      })
    ).toThrow(/already in progress/);

    installer.dropOwner(1);
  });

  it('cancels the install when requested by owner', async () => {
    serverInfo = await createTestServer((_req, _res) => {
      // hanging response
    });
    const baseUrl = serverInfo.baseUrl;

    const delivered: KubeStreamEvent[] = [];
    const installer = new KubectlInstaller((_id, event) => delivered.push(event));

    const streamId = installer.start(10, {
      root,
      baseUrl,
      hostAllowlist: ['127.0.0.1'],
      allowHttp: true,
      platform: 'linux',
      arch: 'x64'
    });

    installer.cancel(10, streamId);

    await vi.waitFor(() => {
      expect(delivered.some(e => e.kind === 'end')).toBe(true);
    });

    const endEvent = delivered.find(e => e.kind === 'end');
    expect(endEvent?.kind === 'end' ? endEvent.reason : undefined).toBe('Installation cancelled');
    expect(installer.isRunning()).toBe(false);
  });
});
