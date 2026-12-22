/**
 * The SFTP session against real OpenSSH sftp-server, from e2e/ssh-lab (Ubuntu
 * 18.04 and Alpine). Start them with `e2e/ssh-lab/lab.sh up` and run with the
 * SSH_LAB / SSH_LAB_KEY it prints; skipped otherwise.
 */
import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import { readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from 'ssh2';
import type {
  SftpRequest,
  SftpResults,
  SftpTransfer,
  SshHostConfig,
  SshPortMessage
} from '@ext/ssh/shared/types';
import { SshHostConnection } from '../SshHostConnection';
import type { SessionPort } from '../SessionBase';

vi.setConfig({ testTimeout: 60_000 });

const LAB = (process.env.SSH_LAB ?? '').split(',').filter(Boolean);
const KEY = process.env.SSH_LAB_KEY ?? '';

let connections: SshHostConnection[] = [];
let locals: string[] = [];
afterEach(() => {
  for (const c of connections) c.shutdown();
  for (const d of locals) fs.rmSync(d, { recursive: true, force: true });
  connections = [];
  locals = [];
});

class Tab implements SessionPort {
  readonly received: SshPortMessage[] = [];
  transfers: SftpTransfer[] = [];
  private listeners: Array<(e: { data: unknown }) => void> = [];
  private next = 0;
  postMessage(message: SshPortMessage): void {
    this.received.push(message);
    if (message.t === 'sftp-transfers') this.transfers = message.transfers;
    const reply = (data: unknown) => setImmediate(() => this.listeners.forEach(l => l({ data })));
    if (message.t === 'prompt' && message.prompt.kind === 'hostkey-unknown') {
      reply({
        t: 'prompt-answer',
        promptId: message.promptId,
        answer: { kind: 'hostkey', decision: 'accept-once' }
      });
    }
    if (message.t === 'sftp-conflict') {
      reply({
        t: 'sftp-conflict-answer',
        conflictId: message.conflictId,
        decision: 'overwrite',
        applyToAll: true
      });
    }
  }
  on(event: 'message' | 'close', listener: (e: { data: unknown }) => void): unknown {
    if (event === 'message') this.listeners.push(listener);
    return this;
  }
  start(): void {}
  close(): void {}
  async until(check: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 45_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise(r => setTimeout(r, 50));
    }
  }
  async request<R extends SftpRequest>(req: R): Promise<SftpResults[R['op']]> {
    const id = `r${this.next++}`;
    this.listeners.forEach(l => l({ data: { t: 'sftp-req', id, req } }));
    let res: Extract<SshPortMessage, { t: 'sftp-res' }> | undefined;
    await this.until(() => {
      res = this.received.find(
        (m): m is Extract<SshPortMessage, { t: 'sftp-res' }> => m.t === 'sftp-res' && m.id === id
      );
      return !!res;
    }, req.op);
    if (!res!.ok) throw new Error(res!.error);
    return res!.result as SftpResults[R['op']];
  }
  settled = () =>
    this.transfers.length > 0 &&
    this.transfers.every(t => !['queued', 'running'].includes(t.state));
  /** Forget finished transfers, and wait until the tab has heard so. */
  async clear(): Promise<void> {
    await this.request({ op: 'clearFinished' });
    await this.until(() => this.transfers.length === 0, 'cleared');
  }
}

const sha = (path: string) => createHash('sha256').update(fs.readFileSync(path)).digest('hex');

describe.runIf(LAB.length > 0 && KEY)('SFTP on real OpenSSH servers', () => {
  it.each(LAB)('%s: upload, list, download round trip; cancel; replace', async target => {
    const [host, port] = target.split(':');
    const connection = new SshHostConnection({
      lookupKnownHosts: async () => [],
      saveKnownHost: () => {},
      reportStatus: () => {},
      onIdle: () => {},
      readFile: path => readFile(path),
      createClient: () => new Client(),
      env: { platform: process.platform }
    });
    connections.push(connection);
    const config: SshHostConfig = {
      id: target,
      name: target,
      kind: 'ssh',
      host,
      port: Number(port),
      user: 'ada',
      auth: { method: 'privateKey', privateKeyPath: KEY }
    };
    const tab = new Tab();
    connection.openSftp('s', config, tab);
    await tab.until(
      () => tab.received.some(m => m.t === 'status' && m.status.state === 'ready'),
      'ready'
    );

    const home = await tab.request({ op: 'home' });
    expect(home).toBe('/home/ada');
    const dir = `${home}/it-${Date.now()}`;
    await tab.request({ op: 'mkdir', path: dir });

    // ── Up: a folder with a binary file in it.
    const local = fs.mkdtempSync(join(tmpdir(), 'darang-sftp-it-'));
    locals.push(local);
    fs.mkdirSync(join(local, 'pkg'));
    fs.writeFileSync(join(local, 'pkg', 'blob.bin'), randomBytes(3 * 1024 * 1024 + 17));
    const want = sha(join(local, 'pkg', 'blob.bin'));
    await tab.request({ op: 'upload', paths: [join(local, 'pkg')], remoteDir: dir });
    await tab.until(tab.settled, 'upload');
    expect(tab.transfers.map(t => t.state)).toEqual(['done']);
    const listed = await tab.request({ op: 'list', path: `${dir}/pkg` });
    expect(listed.entries.map(e => e.name)).toEqual(['blob.bin']);
    expect(listed.entries[0].owner).toBe('ada');

    // ── Down again, byte for byte.
    await tab.clear();
    const back = join(local, 'back');
    fs.mkdirSync(back);
    await tab.request({ op: 'download', paths: [`${dir}/pkg`], localDir: back });
    await tab.until(tab.settled, 'download');
    expect(sha(join(back, 'pkg', 'blob.bin'))).toBe(want);

    // ── Replace on upload (posix-rename), answered "overwrite".
    await tab.clear();
    fs.writeFileSync(join(local, 'pkg', 'blob.bin'), 'replaced');
    await tab.request({
      op: 'upload',
      paths: [join(local, 'pkg', 'blob.bin')],
      remoteDir: `${dir}/pkg`
    });
    await tab.until(tab.settled, 'replace');
    await tab.clear();
    await tab.request({ op: 'download', paths: [`${dir}/pkg/blob.bin`], localDir: back });
    await tab.until(tab.settled, 'download replaced');
    expect(fs.readFileSync(join(back, 'blob.bin'), 'utf8')).toBe('replaced');

    // ── Cancel a large upload mid-way: no part file left on the server.
    await tab.clear();
    fs.writeFileSync(join(local, 'huge.bin'), randomBytes(200 * 1024 * 1024));
    await tab.request({ op: 'upload', paths: [join(local, 'huge.bin')], remoteDir: dir });
    await tab.until(() => tab.transfers.some(t => t.state === 'running' && t.bytes > 0), 'running');
    await tab.request({ op: 'cancel', transferId: tab.transfers[0].id });
    await tab.until(tab.settled, 'cancel');
    expect(tab.transfers[0].state).toBe('cancelled');
    // The part file goes once the server confirms the channel closed.
    let names: string[] = [];
    for (let i = 0; i < 50; i++) {
      names = (await tab.request({ op: 'list', path: dir })).entries.map(e => e.name).sort();
      if (names.length === 1) break;
      await new Promise(r => setTimeout(r, 100));
    }
    expect(names).toEqual(['pkg']);

    await tab.request({ op: 'delete', paths: [dir] });
  });
});
