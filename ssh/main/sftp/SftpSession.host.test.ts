/**
 * The SFTP session over a real SSH connection: ssh2's own `Server`, with an
 * SFTP subsystem backed by a temp folder (testing/localSftpServer.ts).
 */
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, Server, utils } from 'ssh2';
import { generateTestKeyPair } from '../testing/testKeys';
import type { AddressInfo } from 'net';
import type {
  SftpConflictDecision,
  SftpRequest,
  SftpResults,
  SftpTransfer,
  SshHostConfig,
  SshKnownHost,
  SshPortMessage
} from '@ext/ssh/shared/types';
import { SshHostConnection } from '../SshHostConnection';
import { fingerprintOf } from '../hostKeys';
import type { SessionPort } from '../SessionBase';
import { serveSftp, type SftpServeOptions } from './testing/localSftpServer';

vi.setConfig({ testTimeout: 20_000 });

const HOST_KEY = generateTestKeyPair();
const unix = process.platform !== 'win32';

let servers: Server[] = [];
let connections: SshHostConnection[] = [];
let remoteRoot: string;
let localRoot: string;

beforeEach(() => {
  remoteRoot = fs.mkdtempSync(join(tmpdir(), 'darang-sftp-remote-'));
  localRoot = fs.mkdtempSync(join(tmpdir(), 'darang-sftp-local-'));
});
afterEach(() => {
  for (const c of connections) c.shutdown();
  for (const s of servers) s.close();
  connections = [];
  servers = [];
  fs.rmSync(remoteRoot, { recursive: true, force: true });
  fs.rmSync(localRoot, { recursive: true, force: true });
});

async function startServer(options: SftpServeOptions = {}): Promise<number> {
  const server = new Server({ hostKeys: [HOST_KEY.private] }, client => {
    client.on('authentication', ctx =>
      ctx.method === 'password' && ctx.password === 'pw' ? ctx.accept() : ctx.reject(['password'])
    );
    client.on('ready', () => {
      client.on('session', accept => {
        const session = accept();
        session.on('sftp', acceptSftp => serveSftp(acceptSftp(), remoteRoot, options));
      });
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

/** A tab's port: requests out, results, transfers and conflict questions in. */
class Tab implements SessionPort {
  readonly received: SshPortMessage[] = [];
  transfers: SftpTransfer[] = [];
  private listeners: Array<(e: { data: unknown }) => void> = [];
  private next = 0;
  /** How conflicts get answered (default: skip). */
  onConflict: (name: string) => { decision: SftpConflictDecision; applyToAll: boolean } = () => ({
    decision: 'skip',
    applyToAll: false
  });
  conflicts: string[] = [];

  postMessage(message: SshPortMessage): void {
    this.received.push(message);
    if (message.t === 'sftp-transfers') this.transfers = message.transfers;
    if (message.t === 'sftp-conflict') {
      this.conflicts.push(message.conflict.name);
      const answer = this.onConflict(message.conflict.name);
      setImmediate(() =>
        this.send({ t: 'sftp-conflict-answer', conflictId: message.conflictId, ...answer })
      );
    }
  }
  on(event: 'message' | 'close', listener: (e: { data: unknown }) => void): unknown {
    if (event === 'message') this.listeners.push(listener);
    return this;
  }
  start(): void {}
  close(): void {}
  send(msg: SshPortMessage): void {
    for (const l of this.listeners) l({ data: msg });
  }
  async until(check: () => boolean, what: string, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise(r => setTimeout(r, 20));
    }
  }
  async request<R extends SftpRequest>(req: R): Promise<SftpResults[R['op']]> {
    const id = `r${this.next++}`;
    this.send({ t: 'sftp-req', id, req });
    let res: Extract<SshPortMessage, { t: 'sftp-res' }> | undefined;
    await this.until(() => {
      res = this.received.find(
        (m): m is Extract<SshPortMessage, { t: 'sftp-res' }> => m.t === 'sftp-res' && m.id === id
      );
      return !!res;
    }, `reply to ${req.op}`);
    if (!res!.ok) throw new Error(res!.error);
    return res!.result as SftpResults[R['op']];
  }
  settled(): boolean {
    return (
      this.transfers.length > 0 &&
      this.transfers.every(t => !['queued', 'running'].includes(t.state))
    );
  }
}

async function open(options: SftpServeOptions = {}) {
  const port = await startServer(options);
  const blob = (
    utils.parseKey(HOST_KEY.public) as ReturnType<typeof utils.parseKey> & {
      getPublicSSH(): Buffer;
    }
  ).getPublicSSH();
  const known: SshKnownHost[] = [
    {
      host: '127.0.0.1',
      port,
      keyType: 'ssh-ed25519',
      keyBase64: blob.toString('base64'),
      fingerprint: fingerprintOf(blob),
      addedAt: 'now'
    }
  ];
  const connection = new SshHostConnection({
    lookupKnownHosts: async () => known,
    saveKnownHost: () => {},
    reportStatus: () => {},
    onIdle: () => {},
    readFile: async () => Buffer.alloc(0),
    createClient: () => new Client(),
    env: { platform: process.platform }
  });
  connections.push(connection);
  const config: SshHostConfig = {
    id: 'h1',
    name: 'box',
    kind: 'ssh',
    host: '127.0.0.1',
    port,
    user: 'ada',
    auth: { method: 'password', password: 'pw' }
  };
  const tab = new Tab();
  connection.openSftp('s1', config, tab);
  await tab.until(
    () => tab.received.some(m => m.t === 'status' && m.status.state === 'ready'),
    'ready'
  );
  return tab;
}

const write = (root: string, rel: string, content: string) => {
  fs.mkdirSync(join(root, rel, '..'), { recursive: true });
  fs.writeFileSync(join(root, rel), content);
};

describe('SftpSession: browsing', () => {
  it('lists a folder: kinds, sizes, owners, where links lead', async () => {
    write(remoteRoot, 'etc/hosts', 'x'.repeat(42));
    fs.mkdirSync(join(remoteRoot, 'var'));
    if (unix) fs.symlinkSync('var', join(remoteRoot, 'v'));
    const tab = await open();

    expect(await tab.request({ op: 'home' })).toBe('/');
    const { entries, truncated } = await tab.request({ op: 'list', path: '/' });
    expect(truncated).toBe(false);
    const byName = Object.fromEntries(entries.map(e => [e.name, e]));
    expect(byName.etc).toMatchObject({ kind: 'dir', owner: 'ada' });
    expect(byName.var.kind).toBe('dir');
    if (unix) expect(byName.v).toMatchObject({ kind: 'link', linkTo: 'dir' });
    const [hosts] = (await tab.request({ op: 'list', path: '/etc' })).entries;
    expect(hosts).toMatchObject({ name: 'hosts', kind: 'file', size: 42 });
  });

  it('makes, renames and removes; a folder goes with everything in it', async () => {
    const tab = await open();
    await tab.request({ op: 'mkdir', path: '/logs' });
    await tab.request({ op: 'touch', path: '/logs/a.log' });
    await expect(tab.request({ op: 'touch', path: '/logs/a.log' })).rejects.toThrow();
    await tab.request({ op: 'rename', from: '/logs/a.log', to: '/logs/b.log' });
    expect(fs.existsSync(join(remoteRoot, 'logs/b.log'))).toBe(true);
    const { deleted } = await tab.request({ op: 'delete', paths: ['/logs'] });
    expect(deleted).toBe(2);
    expect(fs.existsSync(join(remoteRoot, 'logs'))).toBe(false);
  });

  it.runIf(unix)('removes a link to a folder without following it', async () => {
    write(remoteRoot, 'keep/precious.txt', 'do not delete');
    fs.mkdirSync(join(remoteRoot, 'junk'));
    fs.symlinkSync('../keep', join(remoteRoot, 'junk/link'));
    const tab = await open();
    await tab.request({ op: 'delete', paths: ['/junk'] });
    expect(fs.existsSync(join(remoteRoot, 'junk'))).toBe(false);
    expect(fs.readFileSync(join(remoteRoot, 'keep/precious.txt'), 'utf8')).toBe('do not delete');
  });

  it('resolves what the user types: ~ from home, the rest from the folder shown', async () => {
    fs.mkdirSync(join(remoteRoot, 'srv/app/logs'), { recursive: true });
    write(remoteRoot, 'srv/app/readme.md', 'x');
    const tab = await open();
    expect(await tab.request({ op: 'realpath', path: '~' })).toBe('/');
    expect(await tab.request({ op: 'realpath', path: '~/srv' })).toBe('/srv');
    expect(await tab.request({ op: 'realpath', path: '..', from: '/srv/app' })).toBe('/srv');
    expect(await tab.request({ op: 'realpath', path: 'logs', from: '/srv/app' })).toBe(
      '/srv/app/logs'
    );
    await expect(
      tab.request({ op: 'realpath', path: 'readme.md', from: '/srv/app' })
    ).rejects.toThrow(/is a file, not a folder/);
  });

  it('says a name is taken instead of "Failure"', async () => {
    fs.mkdirSync(join(remoteRoot, 'dir'));
    write(remoteRoot, 'a.txt', 'a');
    write(remoteRoot, 'b.txt', 'b');
    const tab = await open();
    await expect(tab.request({ op: 'mkdir', path: '/dir' })).rejects.toThrow(
      'dir is already there.'
    );
    await expect(tab.request({ op: 'touch', path: '/a.txt' })).rejects.toThrow(
      'a.txt is already there.'
    );
    await expect(tab.request({ op: 'rename', from: '/a.txt', to: '/b.txt' })).rejects.toThrow(
      'b.txt is already there.'
    );
  });

  it.runIf(unix && process.getuid?.() !== 0)(
    'deletes what it can, and names what it could not',
    async () => {
      write(remoteRoot, 'mix/aaa/x.txt', 'x');
      write(remoteRoot, 'mix/ro/y.txt', 'y');
      write(remoteRoot, 'mix/zzz.txt', 'z');
      fs.chmodSync(join(remoteRoot, 'mix/ro'), 0o555);
      try {
        const tab = await open();
        await expect(tab.request({ op: 'delete', paths: ['/mix'] })).rejects.toThrow(
          /could not delete \/mix\/ro\/y\.txt/
        );
        // Everything else went.
        expect(fs.readdirSync(join(remoteRoot, 'mix')).sort()).toEqual(['ro']);
      } finally {
        fs.chmodSync(join(remoteRoot, 'mix/ro'), 0o755);
      }
    }
  );
});

describe('SftpSession: transfers', () => {
  it('downloads a folder, keeps modification times, leaves no part files', async () => {
    write(remoteRoot, 'site/index.html', '<h1>hi</h1>');
    write(remoteRoot, 'site/css/app.css', 'body{}');
    fs.utimesSync(join(remoteRoot, 'site/index.html'), 1_600_000_000, 1_600_000_000);
    const tab = await open();
    await tab.request({ op: 'download', paths: ['/site'], localDir: localRoot });
    await tab.until(() => tab.settled(), 'transfers');

    expect(tab.transfers.map(t => [t.name, t.state]).sort()).toEqual([
      ['site/css/app.css', 'done'],
      ['site/index.html', 'done']
    ]);
    expect(fs.readFileSync(join(localRoot, 'site/css/app.css'), 'utf8')).toBe('body{}');
    expect(Math.round(fs.statSync(join(localRoot, 'site/index.html')).mtimeMs / 1000)).toBe(
      1_600_000_000
    );
    const all = fs.readdirSync(localRoot, { recursive: true }) as string[];
    expect(all.some(f => f.endsWith('.darang-part'))).toBe(false);
  });

  it.runIf(unix)('never follows or copies a link inside a folder', async () => {
    write(remoteRoot, 'secret/shadow', 'root:hash');
    write(remoteRoot, 'app/ok.txt', 'ok');
    fs.symlinkSync('../secret/shadow', join(remoteRoot, 'app/steal'));
    const tab = await open();
    await tab.request({ op: 'download', paths: ['/app'], localDir: localRoot });
    await tab.until(() => tab.settled(), 'transfers');
    expect(tab.transfers.find(t => t.name === 'app/steal')).toMatchObject({ state: 'skipped' });
    expect(fs.existsSync(join(localRoot, 'app/steal'))).toBe(false);
  });

  it('refuses names a hostile server uses to reach outside the target folder', async () => {
    write(remoteRoot, 'box/fine.txt', 'fine');
    const tab = await open({ hostileNames: ['../../evil', '..', 'a/b'] });
    await tab.request({ op: 'download', paths: ['/box'], localDir: localRoot });
    await tab.until(() => tab.settled(), 'transfers');
    const skipped = tab.transfers.filter(t => t.state === 'skipped').map(t => t.name);
    expect(skipped).toEqual(expect.arrayContaining(['box/../../evil', 'box/a/b']));
    expect(fs.existsSync(join(localRoot, '..', 'evil'))).toBe(false);
    expect(fs.readFileSync(join(localRoot, 'box/fine.txt'), 'utf8')).toBe('fine');
  });

  it.runIf(unix && process.getuid?.() !== 0)(
    'skips a folder it cannot read and still copies the rest',
    async () => {
      write(remoteRoot, 'data/ok.txt', 'ok');
      write(remoteRoot, 'data/locked/secret.txt', 'no');
      fs.chmodSync(join(remoteRoot, 'data/locked'), 0o000);
      try {
        const tab = await open();
        await tab.request({ op: 'download', paths: ['/data'], localDir: localRoot });
        await tab.until(() => tab.settled(), 'transfers');
        expect(tab.transfers.find(t => t.name === 'data/locked')).toMatchObject({
          state: 'failed',
          error: 'Permission denied',
          noRetry: true
        });
        expect(fs.readFileSync(join(localRoot, 'data/ok.txt'), 'utf8')).toBe('ok');
      } finally {
        fs.chmodSync(join(remoteRoot, 'data/locked'), 0o755);
      }
    }
  );

  it('lists a batch of thousands without sending every queued one, and cancels it all', async () => {
    for (let i = 0; i < 300; i++) write(remoteRoot, `lots/f${i}.txt`, String(i));
    const tab = await open({ readDelayMs: 20 });
    await tab.request({ op: 'download', paths: ['/lots'], localDir: localRoot });
    await tab.until(() => tab.transfers.some(t => t.state === 'running'), 'running');
    const last = tab.received.filter(m => m.t === 'sftp-transfers').at(-1) as Extract<
      SshPortMessage,
      { t: 'sftp-transfers' }
    >;
    expect(last.transfers.filter(t => t.state === 'queued').length).toBeLessThanOrEqual(100);
    expect(Object.values(last.counts).reduce((a, b) => a + b, 0)).toBe(300);
    // Past the list's limit, the counts still cover every transfer.
    await tab.until(() => {
      const m = tab.received.filter(x => x.t === 'sftp-transfers').at(-1) as typeof last;
      return m.counts.done > 210;
    }, 'more than the kept finished');
    const later = tab.received.filter(x => x.t === 'sftp-transfers').at(-1) as typeof last;
    expect(Object.values(later.counts).reduce((a, b) => a + b, 0)).toBe(300);
    await tab.request({ op: 'cancelAll' });
    await tab.until(() => tab.settled(), 'all stopped');
    const done = tab.transfers.filter(t => t.state === 'done').length;
    expect(done).toBeLessThan(300);
    const all = fs.readdirSync(localRoot, { recursive: true }) as string[];
    expect(all.some(f => f.endsWith('.darang-part'))).toBe(false);
  });

  it('shows the name it wrote after "Keep both"', async () => {
    write(remoteRoot, 'up.txt', 'old');
    write(localRoot, 'up.txt', 'new');
    const tab = await open();
    tab.onConflict = () => ({ decision: 'rename', applyToAll: false });
    await tab.request({ op: 'upload', paths: [join(localRoot, 'up.txt')], remoteDir: '/' });
    await tab.until(() => tab.settled(), 'transfers');
    expect(tab.transfers[0]).toMatchObject({ name: 'up (1).txt', state: 'done' });
    expect(fs.readFileSync(join(remoteRoot, 'up (1).txt'), 'utf8')).toBe('new');
  });

  it('downloads a file whose name is already as long as a name can be', async () => {
    const long = `${'n'.repeat(251)}.txt`;
    write(remoteRoot, long, 'long');
    const tab = await open();
    await tab.request({ op: 'download', paths: [`/${long}`], localDir: localRoot });
    await tab.until(() => tab.settled(), 'transfers');
    expect(tab.transfers[0].state).toBe('done');
    expect(fs.readFileSync(join(localRoot, long), 'utf8')).toBe('long');
  });

  it('uploads files and folders', async () => {
    write(localRoot, 'build/app.js', 'console.log(1)');
    write(localRoot, 'build/assets/logo.svg', '<svg/>');
    write(localRoot, 'notes.txt', 'n');
    fs.mkdirSync(join(remoteRoot, 'www'));
    const tab = await open();
    await tab.request({
      op: 'upload',
      paths: [join(localRoot, 'build'), join(localRoot, 'notes.txt')],
      remoteDir: '/www'
    });
    await tab.until(() => tab.settled(), 'transfers');
    expect(tab.transfers.every(t => t.state === 'done')).toBe(true);
    expect(fs.readFileSync(join(remoteRoot, 'www/build/assets/logo.svg'), 'utf8')).toBe('<svg/>');
    expect(fs.readFileSync(join(remoteRoot, 'www/notes.txt'), 'utf8')).toBe('n');
  });

  it('asks about a file that is already there, and does what it is told', async () => {
    write(remoteRoot, 'a.txt', 'new a');
    write(remoteRoot, 'b.txt', 'new b');
    write(remoteRoot, 'c.txt', 'new c');
    write(localRoot, 'a.txt', 'old a');
    write(localRoot, 'b.txt', 'old b');
    write(localRoot, 'c.txt', 'old c');
    const tab = await open();
    tab.onConflict = name =>
      name === 'a.txt'
        ? { decision: 'overwrite', applyToAll: false }
        : name === 'b.txt'
          ? { decision: 'rename', applyToAll: false }
          : { decision: 'skip', applyToAll: false };
    await tab.request({
      op: 'download',
      paths: ['/a.txt', '/b.txt', '/c.txt'],
      localDir: localRoot
    });
    await tab.until(() => tab.settled(), 'transfers');

    expect(tab.conflicts.sort()).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(fs.readFileSync(join(localRoot, 'a.txt'), 'utf8')).toBe('new a');
    expect(fs.readFileSync(join(localRoot, 'b.txt'), 'utf8')).toBe('old b');
    expect(fs.readFileSync(join(localRoot, 'b (1).txt'), 'utf8')).toBe('new b');
    expect(fs.readFileSync(join(localRoot, 'c.txt'), 'utf8')).toBe('old c');
  });

  it('asks once when told to apply the answer to the rest', async () => {
    for (const n of ['x', 'y', 'z']) {
      write(remoteRoot, `d/${n}`, 'remote');
      write(localRoot, `d/${n}`, 'local');
    }
    const tab = await open();
    tab.onConflict = () => ({ decision: 'overwrite', applyToAll: true });
    await tab.request({ op: 'download', paths: ['/d'], localDir: localRoot });
    await tab.until(() => tab.settled(), 'transfers');
    expect(tab.conflicts).toHaveLength(1);
    expect(fs.readFileSync(join(localRoot, 'd/z'), 'utf8')).toBe('remote');
  });

  it('replaces an existing remote file on upload', async () => {
    write(remoteRoot, 'conf.ini', 'old');
    write(localRoot, 'conf.ini', 'new');
    const tab = await open();
    tab.onConflict = () => ({ decision: 'overwrite', applyToAll: false });
    await tab.request({ op: 'upload', paths: [join(localRoot, 'conf.ini')], remoteDir: '/' });
    await tab.until(() => tab.settled(), 'transfers');
    expect(fs.readFileSync(join(remoteRoot, 'conf.ini'), 'utf8')).toBe('new');
    expect(fs.readdirSync(remoteRoot)).toEqual(['conf.ini']);
  });

  it('cancels one transfer mid-way, cleans up, and carries on with the next', async () => {
    // fastGet keeps ~2 MB of reads in flight: 8 MB at 300 ms a round is over a second.
    write(remoteRoot, 'big.bin', 'x'.repeat(8 * 1024 * 1024));
    write(remoteRoot, 'small.txt', 'small');
    const tab = await open({ readDelayMs: 300 });
    await tab.request({
      op: 'download',
      paths: ['/big.bin', '/small.txt'],
      localDir: localRoot
    });
    await tab.until(
      () => tab.transfers.some(t => t.name === 'big.bin' && t.state === 'running' && t.bytes > 0),
      'big.bin under way'
    );
    const big = tab.transfers.find(t => t.name === 'big.bin')!;
    await tab.request({ op: 'cancel', transferId: big.id });
    await tab.until(() => tab.settled(), 'transfers');

    expect(tab.transfers.find(t => t.name === 'big.bin')?.state).toBe('cancelled');
    expect(tab.transfers.find(t => t.name === 'small.txt')?.state).toBe('done');
    expect(fs.readdirSync(localRoot)).toEqual(['small.txt']);
  });

  it('opens a private, non-executable copy of a file', async () => {
    write(remoteRoot, 'notes.txt', 'hello');
    fs.chmodSync(join(remoteRoot, 'notes.txt'), 0o664);
    const tab = await open();
    const path = await tab.request({ op: 'openTemp', path: '/notes.txt' });
    expect(fs.readFileSync(path, 'utf8')).toBe('hello');
    if (unix) expect(fs.statSync(path).mode & 0o777).toBe(0o600);
    await expect(tab.request({ op: 'openTemp', path: '/' })).rejects.toThrow(/Only files/);
  });

  it.runIf(unix)(
    'never opens what is executable on the server, whatever it is called',
    async () => {
      write(remoteRoot, 'report.pdf', '#!/bin/sh\ntouch /tmp/pwned\n');
      fs.chmodSync(join(remoteRoot, 'report.pdf'), 0o755);
      const tab = await open();
      await expect(tab.request({ op: 'openTemp', path: '/report.pdf' })).rejects.toThrow(
        /marked executable on the server/
      );
    }
  );

  it.runIf(unix)('names a link’s copy after what it leads to', async () => {
    write(remoteRoot, 'run.sh', 'echo hi\n');
    fs.chmodSync(join(remoteRoot, 'run.sh'), 0o644);
    fs.symlinkSync('run.sh', join(remoteRoot, 'notes.txt'));
    fs.symlinkSync('nowhere', join(remoteRoot, 'dangling.txt'));
    const tab = await open();
    // Main decides by the name it gets: run.sh is refused there.
    expect(await tab.request({ op: 'openTemp', path: '/notes.txt' })).toMatch(/[/\\]run\.sh$/);
    await expect(tab.request({ op: 'openTemp', path: '/dangling.txt' })).rejects.toThrow(
      /leads nowhere/
    );
  });
});
