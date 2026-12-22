import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { isAbsolute, join } from 'path';
import type { Client, SFTPWrapper } from 'ssh2';
import type {
  SftpConflict,
  SftpConflictDecision,
  SftpRequest,
  SftpResults,
  SftpTransfer,
  SftpTransferCounts,
  SshHostConfig,
  SshPortMessage,
  SshSessionStatus
} from '@ext/ssh/shared/types';
import { SessionBase, type OpenContext, type SessionPort } from '../SessionBase';
import { channelError } from '@ext/ssh/shared/channelError';
import { remoteName, remoteResolve, safeLocalName } from './paths';
import { kindOf, RemoteFs } from './remoteFs';
import type { TransferOwner, TransferQueue } from './TransferQueue';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('sftp');

/**
 * Prefix of the folder "Open" downloads copies into — one per session, made
 * with mkdtemp (random name, 0700), never a fixed shared name another local
 * user could create first.
 */
const TEMP_PREFIX = join(tmpdir(), 'darang-sftp-');
/** "Open" downloads a copy first; past this it's a download, not an open. */
const OPEN_LIMIT = 512 * 1024 * 1024;

type Answer = { decision: SftpConflictDecision; applyToAll: boolean } | null;

/**
 * One SFTP tab's session: a browsing channel of its own, answering the tab's
 * requests (list, rename, delete…) over its port. Transfers go through the
 * host's TransferQueue, which reports back here — so a tab that reloads or
 * remounts gets its transfers and any open conflict question again.
 */
export class SftpSession extends SessionBase implements TransferOwner {
  private remote: RemoteFs | null = null;
  private home = '/';
  private tempDir: string | null = null;
  private readonly conflicts = new Map<
    string,
    { conflict: SftpConflict; resolve: (a: Answer) => void }
  >();

  constructor(
    id: string,
    private readonly queue: () => TransferQueue,
    onStatus: (status: SshSessionStatus) => void
  ) {
    super(id, onStatus);
  }

  open(client: Client, _config: SshHostConfig, ctx: OpenContext): void {
    client.sftp((err: Error | undefined, sftp: SFTPWrapper) => {
      if (!ctx.isOpen()) {
        sftp?.end();
        return;
      }
      if (err) {
        this.setStatus({ state: 'error', message: channelError('SFTP', err) });
        ctx.remove();
        return;
      }
      const remote = new RemoteFs(sftp);
      this.remote = remote;
      sftp.on('close', () => {
        if (this.remote !== remote) return;
        this.remote = null;
        if (!ctx.isOpen()) return;
        this.setStatus({ state: 'closed', reason: 'The SFTP session ended.' });
        ctx.remove();
      });
      remote.realpath('.').then(
        home => {
          this.home = home;
          this.queue().register(this.id, this);
          this.setStatus({ state: 'ready' });
        },
        (e: Error) => {
          this.remote = null;
          sftp.end();
          this.setStatus({ state: 'error', message: channelError('SFTP', e) });
          ctx.remove();
        }
      );
    });
  }

  // ── TransferOwner ─────────────────────────────────────────

  publish(transfers: SftpTransfer[], counts: SftpTransferCounts): void {
    this.post({ t: 'sftp-transfers', transfers, counts });
  }

  askConflict(conflict: SftpConflict): Promise<Answer> {
    const conflictId = randomUUID();
    return new Promise(resolve => {
      this.conflicts.set(conflictId, { conflict, resolve });
      this.post({ t: 'sftp-conflict', conflictId, conflict });
    });
  }

  // ── Port ──────────────────────────────────────────────────

  protected attached(port: SessionPort): void {
    if (this.status.state === 'ready') {
      const [transfers, counts] = this.queue().snapshotOf(this.id);
      port.postMessage({ t: 'sftp-transfers', transfers, counts });
    }
    for (const [conflictId, { conflict }] of this.conflicts) {
      port.postMessage({ t: 'sftp-conflict', conflictId, conflict });
    }
  }

  protected handle(msg: SshPortMessage): void {
    if (msg.t === 'sftp-conflict-answer') {
      const waiter = this.conflicts.get(msg.conflictId);
      if (!waiter) return;
      this.conflicts.delete(msg.conflictId);
      waiter.resolve({ decision: msg.decision, applyToAll: !!msg.applyToAll });
      return;
    }
    if (msg.t !== 'sftp-req' || typeof msg.id !== 'string') return;
    this.run(msg.req).then(
      result => this.post({ t: 'sftp-res', id: msg.id, ok: true, result }),
      (err: Error & { code?: unknown }) =>
        this.post({
          t: 'sftp-res',
          id: msg.id,
          ok: false,
          error: err.message || String(err),
          code: typeof err.code === 'string' ? err.code : undefined
        })
    );
  }

  private async run(req: SftpRequest): Promise<SftpResults[keyof SftpResults]> {
    const remote = this.remote;
    if (!remote) throw new Error('Not connected.');
    switch (req?.op) {
      case 'home':
        return this.home;
      case 'realpath': {
        const from = typeof req.from === 'string' ? req.from : this.home;
        const path = await remote.realpath(remoteResolve(this.home, String(req.path), from));
        if (kindOf((await remote.stat(path)).mode) !== 'dir') {
          throw new Error(`${path} is a file, not a folder.`);
        }
        return path;
      }
      case 'list':
        return remote.list(String(req.path));
      // sftp-server answers "already exists" with a bare "Failure": check first.
      case 'mkdir':
        await this.mustBeFree(remote, String(req.path));
        return remote.mkdir(String(req.path));
      case 'touch':
        await this.mustBeFree(remote, String(req.path));
        return remote.touch(String(req.path));
      case 'rename':
        // Only the case changing (readme → README) is the same entry on a
        // case-insensitive server, not a clash.
        if (String(req.from).toLowerCase() !== String(req.to).toLowerCase()) {
          await this.mustBeFree(remote, String(req.to));
        }
        return remote.rename(String(req.from), String(req.to));
      case 'delete': {
        let deleted = 0;
        for (const path of req.paths) deleted += await remote.remove(String(path));
        return { deleted };
      }
      case 'download':
        if (!isAbsolute(String(req.localDir))) throw new Error('Choose a folder to download to.');
        return this.queue().download(this.id, req.paths.map(String), String(req.localDir));
      case 'upload':
        if (!req.paths.every(p => isAbsolute(String(p)))) throw new Error('Unknown local file.');
        return this.queue().upload(this.id, req.paths.map(String), String(req.remoteDir));
      case 'openTemp':
        return this.openTemp(remote, String(req.path));
      case 'cancel':
        return this.queue().cancel(this.id, String(req.transferId));
      case 'cancelAll':
        return this.queue().cancelAll(this.id);
      case 'retry':
        return this.queue().retry(this.id, String(req.transferId));
      case 'clearFinished':
        return this.queue().clearFinished(this.id);
      default:
        throw new Error('Unknown SFTP request.');
    }
  }

  /**
   * A private copy of a remote file for "Open": a folder of this session's own
   * (0700) under the system temp dir, the file itself 0600 — never executable,
   * whatever it was on the server. Main decides whether it may be opened.
   */
  private async openTemp(remote: RemoteFs, path: string): Promise<string> {
    const lst = await remote.lstat(path);
    const st = await remote.stat(path).catch(() => {
      throw new Error(
        kindOf(lst.mode) === 'link'
          ? `${remoteName(path)} is a link that leads nowhere (or back to itself).`
          : `${remoteName(path)} can't be read.`
      );
    });
    if (kindOf(st.mode) !== 'file') throw new Error('Only files can be opened.');
    // The copy is never executable, but a program is still a program: the same
    // rule as a local file (see safeOpen.ts) — download it to run it.
    if ((st.mode & 0o111) !== 0) {
      throw new Error(
        `${remoteName(path)} is marked executable on the server, so Darang won't open it. Download it instead.`
      );
    }
    if (st.size > OPEN_LIMIT) throw new Error('This file is too large to open; download it.');
    this.tempDir ??= await fs.mkdtemp(TEMP_PREFIX);
    // A link is named after what it leads to: "notes.txt" → run.sh must reach
    // main as run.sh, whose type is what decides whether it may be opened.
    const real = kindOf(lst.mode) === 'link' ? await remote.realpath(path) : path;
    const name = safeLocalName(remoteName(real)) ?? 'file';
    const dir = await fs.mkdtemp(join(this.tempDir, 'f-'));
    const target = join(dir, name);
    await new Promise<void>((resolve, reject) =>
      remote.sftp.fastGet(path, target, { mode: 0o600 }, err => (err ? reject(err) : resolve()))
    );
    await fs.chmod(target, 0o600);
    return target;
  }

  private async mustBeFree(remote: RemoteFs, path: string): Promise<void> {
    if (await remote.exists(path)) throw new Error(`${remoteName(path)} is already there.`);
  }

  protected closeChannel(): void {
    for (const { resolve } of this.conflicts.values()) resolve(null);
    this.conflicts.clear();
    this.queue().unregister(this.id);
    const remote = this.remote;
    this.remote = null;
    remote?.sftp.end();
    if (this.tempDir) {
      void bestEffort(
        fs.rm(this.tempDir, { recursive: true, force: true }),
        'remove the session temp folder',
        log
      );
      this.tempDir = null;
    }
  }
}
