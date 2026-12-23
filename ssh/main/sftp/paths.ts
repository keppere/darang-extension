// ──────────────────────────────────────────────
// Paths on both sides of an SFTP transfer.
//
// Remote paths are POSIX whatever this machine is (a Windows `path.join`
// would write backslashes, which sftp-server takes as part of a name). Remote
// *names* are untrusted: a server chooses them, and one that names a file
// "../../.bashrc" must not get to write it here.
// ──────────────────────────────────────────────

import { posix, relative, isAbsolute, join, resolve } from 'path';

export const remoteJoin = (dir: string, name: string): string => posix.join(dir, name);
export const remoteParent = (path: string): string => posix.dirname(path);
export const remoteName = (path: string): string => posix.basename(path);

/**
 * What the user typed, made absolute: `~` and `~/x` against the login's home,
 * relative paths and `..` against `from` — the folder they're looking at, as
 * in a shell or any file manager.
 */
export function remoteResolve(home: string, typed: string, from = home): string {
  const t = typed.trim();
  if (!t || t === '~') return home;
  if (t.startsWith('~/')) return posix.normalize(posix.join(home, t.slice(2)));
  return posix.isAbsolute(t) ? posix.normalize(t) : posix.normalize(posix.join(from, t));
}

/** Device names Windows reserves in any folder, with or without an extension. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * A remote entry's name, fit to be one local path component — or null when it
 * can't be: empty, `.`/`..`, or containing a separator or NUL (no legitimate
 * listing entry does; a hostile server's might). On Windows, characters and
 * device names the filesystem refuses are replaced rather than dropped, so a
 * file called `a:b` still arrives (as `a_b`).
 */
export function safeLocalName(name: string, platform: NodeJS.Platform = process.platform) {
  if (!name || name === '.' || name === '..' || /[/\0]/.test(name)) return null;
  if (platform !== 'win32') return name.includes('\\') ? null : name;
  if (name.includes('\\')) return null;
  // eslint-disable-next-line no-control-regex
  let clean = name.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  if (!clean || clean === '.' || clean === '..') return null;
  if (WINDOWS_RESERVED.test(clean)) clean = `_${clean}`;
  return clean;
}

/** True when `path` is `dir` or inside it — the last word before writing a local file. */
export function isInside(dir: string, path: string): boolean {
  const rel = relative(resolve(dir), resolve(path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * The local path for remote `parts` (a name, or a folder path within a
 * download) under `dir`, every part checked. Null when any part is unsafe.
 */
export function localTarget(dir: string, parts: string[]): string | null {
  const safe: string[] = [];
  for (const part of parts) {
    const s = safeLocalName(part);
    if (s === null) return null;
    safe.push(s);
  }
  const target = join(dir, ...safe);
  return isInside(dir, target) ? target : null;
}

/** `name (1).ext`, `name (2).ext`… — the first free one per `exists`. */
export async function freeName(
  path: string,
  exists: (candidate: string) => Promise<boolean>,
  p: { dirname(p: string): string; basename(p: string): string; join(...p: string[]): string }
): Promise<string> {
  const dir = p.dirname(path);
  const base = p.basename(path);
  const dot = base.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ''];
  for (let n = 1; n < 10_000; n++) {
    const candidate = p.join(dir, `${stem} (${n})${ext}`);
    if (!(await exists(candidate))) return candidate;
  }
  throw new Error(`No free name for ${base}.`);
}
