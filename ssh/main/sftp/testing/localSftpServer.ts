// ──────────────────────────────────────────────
// A small SFTP server for tests: ssh2's server-side SFTP, backed by a local
// folder. Every client path is jailed inside `root` ("/" is the root); the
// home directory is "/". Enough of the protocol for Darang's SFTP tab —
// browse, read, write, rename (and OpenSSH's posix-rename), remove, stat.
//
// Kept free of path aliases so the Playwright e2e specs can import it too.
// ──────────────────────────────────────────────

import * as fs from 'fs';
import { join, posix } from 'path';
import { utils, type Attributes, type SFTPWrapper } from 'ssh2';
import { errorMessage } from '@shared/utils/errors';

const { STATUS_CODE, flagsToString } = utils.sftp;

/** Resolve a client path inside the jail. */
function jailed(root: string, path: string): string {
  return join(root, posix.normalize(`/${path}`));
}

function attrsOf(st: fs.Stats): Attributes {
  return {
    mode: st.mode,
    uid: st.uid,
    gid: st.gid,
    size: st.size,
    atime: Math.floor(st.atimeMs / 1000),
    mtime: Math.floor(st.mtimeMs / 1000)
  };
}

function longname(name: string, st: fs.Stats): string {
  const type = st.isDirectory() ? 'd' : st.isSymbolicLink() ? 'l' : '-';
  return `${type}rw-r--r--    1 ada      ada      ${st.size} Jan  1 00:00 ${name}`;
}

function codeOf(err: unknown): number {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') return STATUS_CODE.NO_SUCH_FILE;
  if (code === 'EACCES' || code === 'EPERM') return STATUS_CODE.PERMISSION_DENIED;
  return STATUS_CODE.FAILURE;
}

export interface SftpServeOptions {
  /** Names a hostile server adds to every listing ("../evil"…), as plain files. */
  hostileNames?: string[];
  /** Slow every READ down, so a transfer is still running when a test cancels it. */
  readDelayMs?: number;
}

/** Serve SFTP on an accepted `sftp` subsystem, rooted at `root`. */
export function serveSftp(sftp: SFTPWrapper, root: string, options: SftpServeOptions = {}): void {
  const handles = new Map<number, { fd?: number; dir?: string; listed?: boolean }>();
  let next = 0;
  const newHandle = (value: { fd?: number; dir?: string }) => {
    const id = next++;
    handles.set(id, value);
    const buf = Buffer.alloc(4);
    buf.writeUInt32BE(id);
    return buf;
  };
  const handleOf = (buf: Buffer) =>
    buf.length === 4 ? handles.get(buf.readUInt32BE(0)) : undefined;
  const guard = (reqid: number, fn: () => void) => {
    try {
      fn();
    } catch (err) {
      sftp.status(reqid, codeOf(err), errorMessage(err));
    }
  };

  sftp.on('REALPATH', (reqid, path) => {
    // Like sftp-server: links resolved, as long as that stays inside the jail.
    let normal = posix.normalize(`/${path === '.' ? '' : path}`);
    try {
      const real = fs.realpathSync(jailed(root, normal));
      const rootReal = fs.realpathSync(root);
      if (real.startsWith(rootReal))
        normal = real.slice(rootReal.length).split('\\').join('/') || '/';
    } catch {
      // Doesn't exist (yet): the normalised path is the answer.
    }
    sftp.name(reqid, [{ filename: normal, longname: normal, attrs: {} as Attributes }]);
  });
  sftp.on('OPEN', (reqid, filename, flags) =>
    guard(reqid, () => {
      const fd = fs.openSync(jailed(root, filename), flagsToString(flags) ?? 'r');
      sftp.handle(reqid, newHandle({ fd }));
    })
  );
  sftp.on('READ', (reqid, handle, offset, length) =>
    setTimeout(() => read(reqid, handle, offset, length), options.readDelayMs ?? 0)
  );
  const read = (reqid: number, handle: Buffer, offset: number, length: number) =>
    guard(reqid, () => {
      const h = handleOf(handle);
      if (h?.fd === undefined) return sftp.status(reqid, STATUS_CODE.FAILURE);
      const buf = Buffer.alloc(length);
      const n = fs.readSync(h.fd, buf, 0, length, offset);
      if (n === 0) return sftp.status(reqid, STATUS_CODE.EOF);
      sftp.data(reqid, buf.subarray(0, n));
    });
  sftp.on('WRITE', (reqid, handle, offset, data) =>
    guard(reqid, () => {
      const h = handleOf(handle);
      if (h?.fd === undefined) return sftp.status(reqid, STATUS_CODE.FAILURE);
      fs.writeSync(h.fd, data, 0, data.length, offset);
      sftp.status(reqid, STATUS_CODE.OK);
    })
  );
  sftp.on('FSTAT', (reqid, handle) =>
    guard(reqid, () => {
      const h = handleOf(handle);
      if (h?.fd === undefined) return sftp.status(reqid, STATUS_CODE.FAILURE);
      sftp.attrs(reqid, attrsOf(fs.fstatSync(h.fd)));
    })
  );
  sftp.on('FSETSTAT', reqid => sftp.status(reqid, STATUS_CODE.OK));
  sftp.on('SETSTAT', (reqid, path, attrs) =>
    guard(reqid, () => {
      if (attrs.mtime !== undefined) {
        fs.utimesSync(jailed(root, path), attrs.atime ?? attrs.mtime, attrs.mtime);
      }
      sftp.status(reqid, STATUS_CODE.OK);
    })
  );
  sftp.on('CLOSE', (reqid, handle) => {
    const id = handle.readUInt32BE(0);
    const h = handles.get(id);
    handles.delete(id);
    if (h?.fd !== undefined) fs.closeSync(h.fd);
    sftp.status(reqid, STATUS_CODE.OK);
  });
  sftp.on('OPENDIR', (reqid, path) =>
    guard(reqid, () => {
      const dir = jailed(root, path);
      if (!fs.statSync(dir).isDirectory())
        throw Object.assign(new Error('not a dir'), { code: 'ENOTDIR' });
      sftp.handle(reqid, newHandle({ dir }));
    })
  );
  sftp.on('READDIR', (reqid, handle) =>
    guard(reqid, () => {
      const h = handleOf(handle);
      if (!h?.dir) return sftp.status(reqid, STATUS_CODE.FAILURE);
      if (h.listed) return sftp.status(reqid, STATUS_CODE.EOF);
      h.listed = true;
      const names = fs.readdirSync(h.dir).map(filename => {
        const st = fs.lstatSync(join(h.dir!, filename));
        return { filename, longname: longname(filename, st), attrs: attrsOf(st) };
      });
      const fake = fs.statSync(h.dir);
      for (const filename of options.hostileNames ?? []) {
        names.push({
          filename,
          longname: `-rw-r--r--    1 evil     evil     5 Jan  1 00:00 ${filename}`,
          attrs: { ...attrsOf(fake), mode: 0o100644, size: 5 }
        });
      }
      sftp.name(reqid, names);
    })
  );
  sftp.on('LSTAT', (reqid, path) =>
    guard(reqid, () => sftp.attrs(reqid, attrsOf(fs.lstatSync(jailed(root, path)))))
  );
  sftp.on('STAT', (reqid, path) =>
    guard(reqid, () => sftp.attrs(reqid, attrsOf(fs.statSync(jailed(root, path)))))
  );
  sftp.on('REMOVE', (reqid, path) =>
    guard(reqid, () => {
      fs.unlinkSync(jailed(root, path));
      sftp.status(reqid, STATUS_CODE.OK);
    })
  );
  sftp.on('RMDIR', (reqid, path) =>
    guard(reqid, () => {
      fs.rmdirSync(jailed(root, path));
      sftp.status(reqid, STATUS_CODE.OK);
    })
  );
  sftp.on('MKDIR', (reqid, path) =>
    guard(reqid, () => {
      fs.mkdirSync(jailed(root, path));
      sftp.status(reqid, STATUS_CODE.OK);
    })
  );
  sftp.on('RENAME', (reqid, from, to) =>
    guard(reqid, () => {
      // SFTP v3: a rename never replaces.
      if (fs.existsSync(jailed(root, to))) return sftp.status(reqid, STATUS_CODE.FAILURE, 'exists');
      fs.renameSync(jailed(root, from), jailed(root, to));
      sftp.status(reqid, STATUS_CODE.OK);
    })
  );
  sftp.on('EXTENDED', (reqid, name, data) =>
    guard(reqid, () => {
      if (name !== 'posix-rename@openssh.com')
        return sftp.status(reqid, STATUS_CODE.OP_UNSUPPORTED);
      // Two SSH strings: uint32 length + bytes each.
      const fromLen = data.readUInt32BE(0);
      const from = data.subarray(4, 4 + fromLen).toString();
      const toLen = data.readUInt32BE(4 + fromLen);
      const to = data.subarray(8 + fromLen, 8 + fromLen + toLen).toString();
      fs.renameSync(jailed(root, from), jailed(root, to));
      sftp.status(reqid, STATUS_CODE.OK);
    })
  );
}
