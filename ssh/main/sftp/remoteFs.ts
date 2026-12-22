// ──────────────────────────────────────────────
// ssh2's SFTP channel, as promises, in the shapes the SFTP tab uses.
// ──────────────────────────────────────────────

import type { Attributes, SFTPWrapper, Stats } from 'ssh2';
import type { FileEntry, FileListing } from '@ext/ssh/shared/types';
import { remoteJoin } from './paths';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('sftp');

/** Past this many entries a listing stops (a /proc-sized folder, a runaway log dir). */
export const MAX_LISTING = 20_000;

/** Links resolved at once while listing a folder. */
const LINK_STATS_AT_ONCE = 8;

/** sftp-server's "no such file" (SSH_FX_NO_SUCH_FILE). */
const NO_SUCH_FILE = 2;

const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;

export type RemoteKind = 'dir' | 'file' | 'link' | 'other';

export function kindOf(mode: number): RemoteKind {
  switch (mode & S_IFMT) {
    case S_IFDIR:
      return 'dir';
    case S_IFREG:
      return 'file';
    case S_IFLNK:
      return 'link';
    default:
      return 'other';
  }
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const call = <T>(fn: (cb: (err: Error | null | undefined, value: T) => void) => void) =>
  new Promise<T>((resolve, reject) => fn((err, value) => (err ? reject(err) : resolve(value))));

export class RemoteFs {
  constructor(readonly sftp: SFTPWrapper) {}

  realpath(path: string): Promise<string> {
    return call(cb => this.sftp.realpath(path, cb));
  }

  lstat(path: string): Promise<Stats> {
    return call(cb => this.sftp.lstat(path, cb));
  }

  stat(path: string): Promise<Stats> {
    return call(cb => this.sftp.stat(path, cb));
  }

  /** The entry at `path`, or null when there is none. */
  async lstatOrNull(path: string): Promise<Stats | null> {
    try {
      return await this.lstat(path);
    } catch (err) {
      if ((err as { code?: number }).code === NO_SUCH_FILE) return null;
      throw err;
    }
  }

  async exists(path: string): Promise<boolean> {
    return (await this.lstatOrNull(path)) !== null;
  }

  async readdir(path: string) {
    return call<Array<{ filename: string; longname: string; attrs: Attributes }>>(cb =>
      this.sftp.readdir(path, cb)
    );
  }

  /**
   * A folder's entries, `.` and `..` left out. Readdir's attributes don't
   * follow links (sftp-server lstats), so each link is stat'ed once to say
   * what it points at — a link to a folder is one the user can open.
   */
  async list(path: string, limit = MAX_LISTING): Promise<FileListing> {
    const all = (await this.readdir(path)).filter(e => e.filename !== '.' && e.filename !== '..');
    const truncated = all.length > MAX_LISTING;
    const cap = Math.min(limit, MAX_LISTING);
    // A cap below the tab's: sort first, so which entries stay doesn't depend on the server's order.
    const raw = cap < all.length ? [...all].sort((a, b) => cmp(a.filename, b.filename)) : all;
    const entries: FileEntry[] = [];
    const links: Array<Promise<void>> = [];
    let inFlight = 0;
    const waiting: Array<() => void> = [];
    // Links are stat'ed a few at a time, not one round trip after another.
    const throttled = async <T>(fn: () => Promise<T>): Promise<T> => {
      while (inFlight >= LINK_STATS_AT_ONCE) await new Promise<void>(r => waiting.push(r));
      inFlight++;
      try {
        return await fn();
      } finally {
        inFlight--;
        waiting.shift()?.();
      }
    };
    for (const { filename, longname, attrs } of raw.slice(0, cap)) {
      const kind = kindOf(attrs.mode ?? 0);
      const entry: FileEntry = {
        name: filename,
        kind,
        size: attrs.size ?? 0,
        mtime: (attrs.mtime ?? 0) * 1000,
        mode: (attrs.mode ?? 0) & 0o7777,
        owner: ownerOf(longname) ?? String(attrs.uid ?? '')
      };
      if (kind === 'link') {
        links.push(
          throttled(() => this.stat(remoteJoin(path, filename))).then(
            s => {
              const k = kindOf(s.mode);
              entry.linkTo = k === 'link' ? 'other' : k;
            },
            () => {
              entry.linkTo = null;
            }
          )
        );
      }
      entries.push(entry);
    }
    await Promise.all(links);
    return { entries, truncated, total: all.length };
  }

  mkdir(path: string): Promise<void> {
    return call(cb => this.sftp.mkdir(path, err => cb(err, undefined)));
  }

  /** Create `path` as an empty file; fails if anything is there already. */
  async touch(path: string): Promise<void> {
    const handle = await call<Buffer>(cb => this.sftp.open(path, 'wx', cb));
    await call(cb => this.sftp.close(handle, err => cb(err, undefined)));
  }

  rename(from: string, to: string): Promise<void> {
    return call(cb => this.sftp.rename(from, to, err => cb(err, undefined)));
  }

  /**
   * Rename over an existing target. SFTP v3's rename refuses to; OpenSSH's
   * posix-rename extension replaces atomically. Without it, the old target
   * goes first.
   */
  async replace(from: string, to: string): Promise<void> {
    try {
      await call(cb => this.sftp.ext_openssh_rename(from, to, err => cb(err, undefined)));
    } catch {
      await bestEffort(this.unlink(to), 'remove the old target before a rename', log);
      await this.rename(from, to);
    }
  }

  unlink(path: string): Promise<void> {
    return call(cb => this.sftp.unlink(path, err => cb(err, undefined)));
  }

  rmdir(path: string): Promise<void> {
    return call(cb => this.sftp.rmdir(path, err => cb(err, undefined)));
  }

  utimes(path: string, atimeSec: number, mtimeSec: number): Promise<void> {
    return call(cb => this.sftp.utimes(path, atimeSec, mtimeSec, err => cb(err, undefined)));
  }

  /**
   * Delete `path`; a folder with everything in it. Uses lstat throughout: a
   * link is removed, never followed — deleting a link to `/` must not recurse
   * into `/`. Returns how many entries were removed.
   */
  async remove(path: string): Promise<number> {
    const failures: string[] = [];
    const count = await this.removeAll(path, failures);
    if (failures.length) {
      const more = failures.length > 1 ? ` (and ${failures.length - 1} more)` : '';
      throw new Error(`${count} deleted; could not delete ${failures[0]}${more}`);
    }
    return count;
  }

  private async removeAll(path: string, failures: string[]): Promise<number> {
    let count = 0;
    try {
      const st = await this.lstat(path);
      if (kindOf(st.mode) !== 'dir') {
        await this.unlink(path);
        return 1;
      }
      // Whatever can go, goes: one entry that won't must not keep the rest.
      for (const { filename } of await this.readdir(path)) {
        if (filename === '.' || filename === '..') continue;
        count += await this.removeAll(remoteJoin(path, filename), failures);
      }
      await this.rmdir(path);
      count++;
    } catch (err) {
      // A folder that still holds what couldn't be deleted is not news.
      if (!failures.some(f => f.startsWith(`${path}/`))) {
        failures.push(`${path}: ${errorMessage(err)}`);
      }
    }
    return count;
  }
}

/** `drwxr-xr-x  2 root  root  4096 Jul 17 13:34 etc` → "root". */
export function ownerOf(longname: string): string | null {
  const fields = longname.trim().split(/\s+/);
  return fields.length >= 9 ? fields[2] : null;
}
