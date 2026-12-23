// ──────────────────────────────────────────────
// Every file transfer on one host, on one SFTP channel of its own.
//
// One channel for all of a host's SFTP tabs, beside each tab's browsing
// channel — OpenSSH allows 10 channels per connection by default, shared with
// terminals and the Monitor. One file at a time on it: ssh2's fastGet/fastPut
// can't be stopped individually, so cancelling means ending the channel, and a
// second transfer on it would die too. Throughput doesn't suffer — fastGet and
// fastPut already pipeline within a file.
//
// Files land under `<name>.darang-part` and are renamed once complete, so a
// cancelled or failed transfer never leaves a truncated file under the real
// name. Symbolic links inside a folder being copied are neither followed nor
// copied (a link to / or to /etc/shadow must not come along).
// ──────────────────────────────────────────────

import { randomUUID } from 'crypto';
import { promises as fs, unlinkSync, type Dirent, type Stats as LocalStats } from 'fs';
import { basename, dirname, join } from 'path';
import { posix } from 'path';
import type { SFTPWrapper } from 'ssh2';
import type {
  SftpConflict,
  SftpConflictDecision,
  SftpTransfer,
  SftpTransferCounts
} from '@ext/ssh/shared/types';
import { freeName, localTarget, remoteJoin, remoteName } from './paths';
import { kindOf, RemoteFs } from './remoteFs';
import { bestEffort, sleep } from '@shared/utils/async';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('sftp');

export const PART_SUFFIX = '.darang-part';

/** Longest file name most filesystems take (ext4, APFS, NTFS), in bytes. */
const NAME_MAX = 255;

/**
 * Where a transfer writes before it's complete: `<name>.darang-part` beside
 * the target — or, for a name already close to the filesystem's limit, a
 * short hidden one, since the suffix would push it over.
 */
export function partPathFor(
  target: string,
  p: { dirname(p: string): string; basename(p: string): string; join(...p: string[]): string }
): string {
  const name = p.basename(target);
  if (Buffer.byteLength(name + PART_SUFFIX) <= NAME_MAX) return `${target}${PART_SUFFIX}`;
  return p.join(p.dirname(target), `.${randomUUID().slice(0, 8)}${PART_SUFFIX}`);
}
/** Finished transfers kept per tab for the tray; older ones are forgotten. */
const KEEP_FINISHED = 200;
/** Progress reaches a tab at most this often. */
const PUBLISH_MS = 250;
/**
 * Queued transfers listed to a tab; the rest are only counted. A folder of
 * thousands would otherwise be cloned across and rendered four times a second.
 */
const LIST_QUEUED = 100;

/** The tab a transfer was started from: where its progress and questions go. */
export interface TransferOwner {
  publish(transfers: SftpTransfer[], counts: SftpTransferCounts): void;
  /** Resolves null when the tab can't answer (it closed). */
  askConflict(
    conflict: SftpConflict
  ): Promise<{ decision: SftpConflictDecision; applyToAll: boolean } | null>;
}

interface Batch {
  /** A decision the user made "for all" in this batch. */
  decision: SftpConflictDecision | null;
}

interface Job {
  transfer: SftpTransfer;
  owner: string;
  batch: Batch;
  /** The source's modification time (s) and permission bits. */
  mtime: number;
  mode: number;
  cancelled: boolean;
  /** Set while the job runs: stops waiting for it at once (see `stop`). */
  abort?: () => void;
  /** Its part file, once it has one — removed if the connection dies under it. */
  part?: string;
}

const FINISHED = new Set(['done', 'failed', 'cancelled', 'skipped']);

export class TransferQueue {
  private jobs: Job[] = [];
  private readonly owners = new Map<string, TransferOwner>();
  private channel: RemoteFs | null = null;
  private opening: Promise<RemoteFs> | null = null;
  private running: Job | null = null;
  private pumping = false;
  private closed = false;
  private readonly publishTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Finished transfers trimmed from a tab's list, by state — still part of its counts. */
  private readonly trimmed = new Map<string, Partial<SftpTransferCounts>>();

  constructor(private readonly openSftp: () => Promise<SFTPWrapper>) {}

  register(ownerId: string, owner: TransferOwner): void {
    this.owners.set(ownerId, owner);
    owner.publish(...this.snapshotOf(ownerId));
  }

  /** The tab closed: its queued and running transfers stop, and are forgotten. */
  unregister(ownerId: string): void {
    this.owners.delete(ownerId);
    this.trimmed.delete(ownerId);
    for (const job of this.jobs) if (job.owner === ownerId) this.stop(job);
    this.jobs = this.jobs.filter(j => j.owner !== ownerId || j === this.running);
  }

  transfersOf(ownerId: string): SftpTransfer[] {
    return this.jobs.filter(j => j.owner === ownerId).map(j => ({ ...j.transfer }));
  }

  /**
   * What a tab is shown: every running and finished transfer (finished ones
   * are trimmed to KEEP_FINISHED), the next LIST_QUEUED queued, and counts
   * over all of them.
   */
  snapshotOf(ownerId: string): [SftpTransfer[], SftpTransferCounts] {
    const counts: SftpTransferCounts = {
      queued: 0,
      running: 0,
      done: 0,
      failed: 0,
      cancelled: 0,
      skipped: 0
    };
    for (const [state, n] of Object.entries(this.trimmed.get(ownerId) ?? {})) {
      counts[state as keyof SftpTransferCounts] += n ?? 0;
    }
    const listed: SftpTransfer[] = [];
    for (const job of this.jobs) {
      if (job.owner !== ownerId) continue;
      const state = job.transfer.state;
      counts[state]++;
      if (state !== 'queued' || counts.queued <= LIST_QUEUED) listed.push({ ...job.transfer });
    }
    return [listed, counts];
  }

  /** Whether a tab has work that closing it would cut off. */
  hasActive(ownerId: string): boolean {
    return this.jobs.some(j => j.owner === ownerId && !FINISHED.has(j.transfer.state));
  }

  // ── Queueing ──────────────────────────────────────────────

  /** Queue remote files and folders for download into local `localDir`. */
  async download(ownerId: string, paths: string[], localDir: string): Promise<void> {
    const remote = await this.fs();
    const batch: Batch = { decision: null };
    // Whatever got queued before a failure still runs — and the channel is
    // given back when the queue drains either way.
    try {
      await this.queueDownloads(remote, ownerId, batch, paths, localDir);
    } finally {
      this.pump();
    }
  }

  private async queueDownloads(
    remote: RemoteFs,
    ownerId: string,
    batch: Batch,
    paths: string[],
    localDir: string
  ): Promise<void> {
    for (const path of paths) {
      const st = await remote.lstat(path);
      const name = remoteName(path);
      let kind = kindOf(st.mode);
      let stat = st;
      // A link the user picked is followed to a file — that is what they asked for.
      if (kind === 'link') {
        stat = await remote.stat(path).catch(() => st);
        kind = kindOf(stat.mode) === 'file' ? 'file' : 'link';
      }
      if (kind === 'dir') await this.walkRemote(remote, ownerId, batch, path, [name], localDir);
      else this.addDownload(ownerId, batch, path, [name], localDir, stat, kind);
    }
  }

  private async walkRemote(
    remote: RemoteFs,
    ownerId: string,
    batch: Batch,
    dir: string,
    parts: string[],
    localDir: string
  ): Promise<void> {
    const target = localTarget(localDir, parts);
    if (!target) {
      this.addSkipped(ownerId, 'download', parts.join('/'), dir, 'Unsafe name — not copied');
      return;
    }
    let listing: Awaited<ReturnType<RemoteFs['readdir']>>;
    try {
      await fs.mkdir(target, { recursive: true });
      listing = await remote.readdir(dir);
    } catch (err) {
      // An unreadable folder is one failed entry, not the end of the batch.
      this.addFailed(ownerId, 'download', parts.join('/'), dir, readable(err));
      return;
    }
    for (const { filename, attrs } of listing) {
      if (filename === '.' || filename === '..') continue;
      const path = remoteJoin(dir, filename);
      const kind = kindOf(attrs.mode ?? 0);
      if (kind === 'dir') {
        await this.walkRemote(remote, ownerId, batch, path, [...parts, filename], localDir);
      } else {
        this.addDownload(ownerId, batch, path, [...parts, filename], localDir, attrs, kind);
      }
    }
  }

  private addDownload(
    ownerId: string,
    batch: Batch,
    source: string,
    parts: string[],
    localDir: string,
    attrs: { size?: number; mtime?: number; mode?: number },
    kind: string
  ): void {
    const name = parts.join('/');
    if (kind === 'link')
      return this.addSkipped(ownerId, 'download', name, source, 'Link — not followed');
    if (kind !== 'file')
      return this.addSkipped(ownerId, 'download', name, source, 'Not a regular file');
    const target = localTarget(localDir, parts);
    if (!target)
      return this.addSkipped(ownerId, 'download', name, source, 'Unsafe name — not copied');
    this.add(ownerId, batch, {
      direction: 'download',
      name,
      source,
      target,
      total: attrs.size ?? 0,
      mtime: attrs.mtime ?? 0,
      mode: attrs.mode ?? 0o644
    });
  }

  /** Queue local files and folders for upload into remote `remoteDir`. */
  async upload(ownerId: string, paths: string[], remoteDir: string): Promise<void> {
    const remote = await this.fs();
    const batch: Batch = { decision: null };
    try {
      await this.queueUploads(remote, ownerId, batch, paths, remoteDir);
    } finally {
      this.pump();
    }
  }

  private async queueUploads(
    remote: RemoteFs,
    ownerId: string,
    batch: Batch,
    paths: string[],
    remoteDir: string
  ): Promise<void> {
    for (const path of paths) {
      const name = basename(path);
      let st = await fs.lstat(path);
      // A link the user picked is followed to a file, never into a folder.
      if (st.isSymbolicLink()) {
        st = await fs.stat(path).catch(() => st);
        if (st.isDirectory()) {
          this.addSkipped(ownerId, 'upload', name, path, 'Link to a folder — not followed');
          continue;
        }
      }
      if (st.isDirectory()) {
        await this.walkLocal(remote, ownerId, batch, path, [name], remoteDir);
      } else {
        this.addUpload(ownerId, batch, path, [name], remoteDir, st);
      }
    }
  }

  private async walkLocal(
    remote: RemoteFs,
    ownerId: string,
    batch: Batch,
    dir: string,
    parts: string[],
    remoteDir: string
  ): Promise<void> {
    const target = posix.join(remoteDir, ...parts);
    let entries: Dirent[];
    try {
      if (!(await remote.exists(target))) await remote.mkdir(target);
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      this.addFailed(ownerId, 'upload', parts.join('/'), dir, readable(err));
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await this.walkLocal(remote, ownerId, batch, path, [...parts, entry.name], remoteDir);
      } else {
        this.addUpload(
          ownerId,
          batch,
          path,
          [...parts, entry.name],
          remoteDir,
          await fs.lstat(path)
        );
      }
    }
  }

  private addUpload(
    ownerId: string,
    batch: Batch,
    source: string,
    parts: string[],
    remoteDir: string,
    st: LocalStats
  ): void {
    const name = parts.join('/');
    if (st.isSymbolicLink())
      return this.addSkipped(ownerId, 'upload', name, source, 'Link — not followed');
    if (!st.isFile()) return this.addSkipped(ownerId, 'upload', name, source, 'Not a regular file');
    this.add(ownerId, batch, {
      direction: 'upload',
      name,
      source,
      target: posix.join(remoteDir, ...parts),
      total: st.size,
      mtime: Math.floor(st.mtimeMs / 1000),
      mode: st.mode
    });
  }

  private add(
    ownerId: string,
    batch: Batch,
    t: Pick<SftpTransfer, 'direction' | 'name' | 'source' | 'target' | 'total'> & {
      mtime: number;
      mode: number;
    }
  ): void {
    this.jobs.push({
      owner: ownerId,
      batch,
      mtime: t.mtime,
      mode: t.mode,
      cancelled: false,
      transfer: {
        id: randomUUID(),
        direction: t.direction,
        name: t.name,
        source: t.source,
        target: t.target,
        bytes: 0,
        total: t.total,
        rate: 0,
        state: 'queued'
      }
    });
    this.publish(ownerId);
  }

  private addSkipped(
    ownerId: string,
    direction: SftpTransfer['direction'],
    name: string,
    source: string,
    error: string
  ): void {
    this.jobs.push({
      owner: ownerId,
      batch: { decision: null },
      mtime: 0,
      mode: 0,
      cancelled: false,
      transfer: {
        id: randomUUID(),
        direction,
        name,
        source,
        target: '',
        bytes: 0,
        total: 0,
        rate: 0,
        state: 'skipped',
        error
      }
    });
    this.publish(ownerId);
  }

  /** A folder that couldn't be read or made: a failure, but nothing Retry could redo. */
  private addFailed(
    ownerId: string,
    direction: SftpTransfer['direction'],
    name: string,
    source: string,
    error: string
  ): void {
    this.addSkipped(ownerId, direction, name, source, error);
    Object.assign(this.jobs[this.jobs.length - 1].transfer, { state: 'failed', noRetry: true });
  }

  // ── Control ───────────────────────────────────────────────

  /** Stop everything a tab has queued or running. */
  cancelAll(ownerId: string): void {
    for (const job of this.jobs) if (job.owner === ownerId) this.stop(job);
    this.publish(ownerId);
  }

  cancel(ownerId: string, transferId: string): void {
    const job = this.jobs.find(j => j.owner === ownerId && j.transfer.id === transferId);
    if (job) this.stop(job);
    this.publish(ownerId);
  }

  retry(ownerId: string, transferId: string): void {
    const job = this.jobs.find(j => j.owner === ownerId && j.transfer.id === transferId);
    if (!job || job.transfer.noRetry || !['failed', 'cancelled'].includes(job.transfer.state)) {
      return;
    }
    Object.assign(job.transfer, { state: 'queued', bytes: 0, rate: 0, error: undefined });
    job.cancelled = false;
    // To the back of the queue, like a new request.
    this.jobs = [...this.jobs.filter(j => j !== job), job];
    this.publish(ownerId);
    this.pump();
  }

  clearFinished(ownerId: string): void {
    this.trimmed.delete(ownerId);
    this.jobs = this.jobs.filter(j => j.owner !== ownerId || !FINISHED.has(j.transfer.state));
    this.publish(ownerId);
  }

  /** The connection is gone: nothing more can move. */
  shutdown(reason: string): void {
    this.closed = true;
    // Stop waiting on a transfer whose channel is gone with the connection.
    const running = this.running;
    running?.abort?.();
    // The worker may be stopped as soon as the connection has gone, before any
    // async cleanup could run: a local part file goes now. (One on the server
    // can't be removed without a connection; the next transfer overwrites it.)
    if (running?.part && running.transfer.direction === 'download') {
      try {
        unlinkSync(running.part);
      } catch {
        // Not there, or already gone.
      }
    }
    for (const job of this.jobs) {
      if (FINISHED.has(job.transfer.state)) continue;
      job.cancelled = true;
      Object.assign(job.transfer, { state: 'failed', error: reason, rate: 0 });
      this.publish(job.owner);
    }
    this.channel = null;
    this.opening = null;
  }

  private stop(job: Job): void {
    if (FINISHED.has(job.transfer.state)) return;
    job.cancelled = true;
    if (job === this.running) {
      // The only way to stop fastGet/fastPut: end the channel under it. Its
      // requests fail only once the server confirms the close, so the job
      // stops waiting now rather than on the server's word.
      this.channel?.sftp.end();
      this.channel = null;
      job.abort?.();
    } else {
      Object.assign(job.transfer, { state: 'cancelled', rate: 0 });
    }
  }

  // ── Running ───────────────────────────────────────────────

  private async fs(): Promise<RemoteFs> {
    if (this.closed) throw new Error('Disconnected.');
    if (this.channel) return this.channel;
    this.opening ??= this.openSftp().then(sftp => {
      const remote = new RemoteFs(sftp);
      sftp.on('close', () => {
        if (this.channel === remote) this.channel = null;
      });
      this.channel = remote;
      this.opening = null;
      return remote;
    });
    try {
      return await this.opening;
    } catch (err) {
      this.opening = null;
      throw err;
    }
  }

  private pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    void (async () => {
      try {
        for (;;) {
          const job = this.jobs.find(j => j.transfer.state === 'queued' && !j.cancelled);
          if (!job || this.closed) break;
          this.running = job;
          await this.run(job);
          this.running = null;
          // Its tab closed while it ran: nobody is left to show it to.
          if (!this.owners.has(job.owner)) this.jobs = this.jobs.filter(j => j !== job);
          this.trim(job.owner);
          this.publish(job.owner);
        }
      } finally {
        this.pumping = false;
        this.running = null;
        // Nothing left to move: give the channel back to the connection.
        if (!this.jobs.some(j => j.transfer.state === 'queued')) {
          this.channel?.sftp.end();
          this.channel = null;
        }
      }
    })();
  }

  private async run(job: Job): Promise<void> {
    const t = job.transfer;
    let remote: RemoteFs;
    try {
      remote = await this.fs();
    } catch (err) {
      Object.assign(t, { state: 'failed', error: readable(err) });
      return;
    }
    t.state = 'running';
    this.publish(job.owner);
    // Named once the target is final: "keep both" can move it to a free name.
    let part = '';
    try {
      const plan = await this.resolveConflict(job, remote);
      if (plan === 'skip') return;
      part = partPathFor(
        t.target,
        t.direction === 'download' ? { dirname, basename, join } : posix
      );
      job.part = part;
      if (job.cancelled) throw new Error('cancelled');
      const progress = this.progress(job);
      if (t.direction === 'download') {
        await fs.mkdir(dirname(t.target), { recursive: true });
        await this.abortable(job, part, done =>
          remote.sftp.fastGet(t.source, part, { step: progress }, done)
        );
        await fs.rename(part, t.target);
        const now = Date.now() / 1000;
        await bestEffort(
          fs.utimes(t.target, now, job.mtime || now),
          'keep the modification time of a download',
          log
        );
      } else {
        await this.abortable(job, part, done =>
          remote.sftp.fastPut(t.source, part, { step: progress, mode: job.mode & 0o777 }, done)
        );
        if (plan === 'replace') await remote.replace(part, t.target);
        else await remote.rename(part, t.target);
        const now = Math.floor(Date.now() / 1000);
        await bestEffort(
          remote.utimes(t.target, now, job.mtime || now),
          'keep the modification time of an upload',
          log
        );
      }
      Object.assign(t, { state: 'done', bytes: t.total, rate: 0 });
    } catch (err) {
      if (part) await this.cleanUp(t.direction, part);
      if (job.cancelled) Object.assign(t, { state: 'cancelled', rate: 0 });
      else Object.assign(t, { state: 'failed', rate: 0, error: readable(err, part, t.target) });
    }
  }

  /**
   * What to do about an existing target: `write` (nothing there), `replace`
   * (overwrite it), or `skip`. A rename decision moves `target` to a free name.
   */
  private async resolveConflict(job: Job, remote: RemoteFs): Promise<'write' | 'replace' | 'skip'> {
    const t = job.transfer;
    const existing =
      t.direction === 'download'
        ? await fs.lstat(t.target).then(
            s => ({ size: s.size, mtime: s.mtimeMs }),
            () => null
          )
        : await remote
            .lstatOrNull(t.target)
            .then(s => (s ? { size: s.size, mtime: s.mtime * 1000 } : null));
    if (!existing) return 'write';

    let decision = job.batch.decision;
    if (!decision) {
      const owner = this.owners.get(job.owner);
      const answer = await owner?.askConflict({
        direction: t.direction,
        name: t.name,
        target: t.target,
        existing,
        incoming: { size: t.total, mtime: job.mtime * 1000 }
      });
      if (!answer) {
        Object.assign(t, { state: 'skipped', error: 'Already there' });
        return 'skip';
      }
      decision = answer.decision;
      if (answer.applyToAll) job.batch.decision = decision;
    }
    switch (decision) {
      case 'skip':
        Object.assign(t, { state: 'skipped', error: 'Already there' });
        return 'skip';
      case 'overwrite-newer':
        if (job.mtime * 1000 <= existing.mtime) {
          Object.assign(t, { state: 'skipped', error: 'Not newer' });
          return 'skip';
        }
        return 'replace';
      case 'rename':
        t.target =
          t.direction === 'download'
            ? await freeName(
                t.target,
                p =>
                  fs.lstat(p).then(
                    () => true,
                    () => false
                  ),
                {
                  dirname,
                  basename,
                  join
                }
              )
            : await freeName(t.target, p => remote.exists(p), posix);
        // The tray names what was written, not what was asked for.
        t.name = t.name.replace(
          /[^/]*$/,
          t.direction === 'download' ? basename(t.target) : posix.basename(t.target)
        );
        return 'write';
      default:
        return 'replace';
    }
  }

  /**
   * Run one fastGet/fastPut, settling early if the job is stopped. The copy it
   * abandons may still write its part file before the channel finally closes,
   * so that is removed again once it does.
   */
  private abortable(
    job: Job,
    part: string,
    start: (done: (err?: Error | null) => void) => void
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      job.abort = () => {
        if (settled) return;
        settled = true;
        reject(new Error('cancelled'));
      };
      start(err => {
        if (settled) {
          if (job.cancelled) void this.cleanUp(job.transfer.direction, part);
          return;
        }
        settled = true;
        if (err) reject(err);
        else resolve();
      });
    }).finally(() => {
      job.abort = undefined;
    });
  }

  /** Remove a part file left by a failed or cancelled transfer. */
  private async cleanUp(direction: SftpTransfer['direction'], part: string): Promise<void> {
    if (direction === 'download') {
      // Windows holds the file until ssh2 closes it; give that a moment.
      for (let i = 0; i < 5; i++) {
        try {
          await fs.unlink(part);
          return;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
          await sleep(100);
        }
      }
      return;
    }
    // The channel may have been ended to cancel; a fresh one removes the part.
    try {
      const remote = await this.fs();
      await remote.unlink(part);
    } catch {
      // Nothing there, or no connection left to remove it with.
    }
  }

  private progress(job: Job) {
    let lastBytes = 0;
    let lastAt = Date.now();
    return (transferred: number, _chunk: number, total: number) => {
      const t = job.transfer;
      t.bytes = transferred;
      t.total = total;
      const now = Date.now();
      if (now - lastAt >= 500) {
        const instant = ((transferred - lastBytes) * 1000) / (now - lastAt);
        t.rate = t.rate ? t.rate * 0.6 + instant * 0.4 : instant;
        lastBytes = transferred;
        lastAt = now;
      }
      this.publish(job.owner);
    };
  }

  /** Keep a tab's list from growing without end: the oldest finished go first. */
  private trim(ownerId: string): void {
    const finished = this.jobs.filter(j => j.owner === ownerId && FINISHED.has(j.transfer.state));
    const drop = new Set(finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED)));
    if (!drop.size) return;
    const tally = this.trimmed.get(ownerId) ?? {};
    for (const job of drop) tally[job.transfer.state] = (tally[job.transfer.state] ?? 0) + 1;
    this.trimmed.set(ownerId, tally);
    this.jobs = this.jobs.filter(j => !drop.has(j));
  }

  private publish(ownerId: string): void {
    if (this.publishTimers.has(ownerId)) return;
    this.publishTimers.set(
      ownerId,
      setTimeout(() => {
        this.publishTimers.delete(ownerId);
        this.owners.get(ownerId)?.publish(...this.snapshotOf(ownerId));
      }, PUBLISH_MS)
    );
  }
}

/**
 * An error in words for the tray: Node's and sftp-server's codes named, and
 * never the internal part-file name (the user never chose that file).
 */
export function readable(err: unknown, part?: string, target?: string): string {
  const e = err as { message?: string; code?: unknown } | undefined;
  let message = e?.message ?? String(err);
  if (part && target) message = message.split(part).join(target);
  switch (e?.code) {
    case 'EACCES':
    case 'EPERM':
    case 3:
      return 'Permission denied';
    case 'ENOSPC':
      return 'No space left on this computer';
    case 'ENOENT':
    case 2:
      return 'No such file or folder';
    case 'EROFS':
      return 'Read-only file system';
    default:
      return message.replace(/^E[A-Z]+: /, '');
  }
}
