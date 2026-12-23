import type { FileListing, SftpRequest, SftpResults } from '@ext/ssh/shared/types';

/**
 * One side of the SFTP tab — the server or this machine. A FilePane shows any
 * source the same way; what differs is only how each operation is done.
 */
export interface FileSource {
  side: 'remote' | 'local';
  home(): Promise<string>;
  /** The folder the user typed in the path bar, made absolute (relative to `from`). */
  resolve(typed: string, from?: string): Promise<string>;
  list(path: string): Promise<FileListing>;
  mkdir(path: string): Promise<void>;
  touch(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Remote: deleted outright. Local: moved to the OS trash. */
  remove(paths: string[]): Promise<void>;
  join(dir: string, name: string): string;
  parent(path: string): string;
}

export type SftpRequestFn = <R extends SftpRequest>(req: R) => Promise<SftpResults[R['op']]>;

const posixJoin = (dir: string, name: string) =>
  dir.endsWith('/') ? dir + name : `${dir}/${name}`;
const posixParent = (path: string) => {
  const trimmed = path.replace(/\/+$/, '');
  const i = trimmed.lastIndexOf('/');
  return i <= 0 ? '/' : trimmed.slice(0, i);
};

/** The server, through the SFTP session's port. Paths are POSIX, whatever this machine is. */
export function remoteSource(request: SftpRequestFn): FileSource {
  return {
    side: 'remote',
    home: () => request({ op: 'home' }),
    resolve: (typed, from) => request({ op: 'realpath', path: typed, from }),
    list: path => request({ op: 'list', path }),
    mkdir: path => request({ op: 'mkdir', path }),
    touch: path => request({ op: 'touch', path }),
    rename: (from, to) => request({ op: 'rename', from, to }),
    remove: async paths => {
      await request({ op: 'delete', paths });
    },
    join: posixJoin,
    parent: posixParent
  };
}

/** A Windows path ("C:\\Users") uses backslashes; everything else, slashes. */
const isWindowsPath = (path: string) => /^[A-Za-z]:[\\/]?/.test(path) || path.startsWith('\\\\');

const localJoin = (dir: string, name: string) => {
  if (!isWindowsPath(dir)) return posixJoin(dir, name);
  // Either separator may be there ("C:/Users" typed, "C:\\Users" from Node).
  return /[\\/]$/.test(dir) ? dir + name : `${dir}\\${name}`;
};

const localParent = (path: string) => {
  if (!isWindowsPath(path)) return posixParent(path);
  const trimmed = path.replace(/[\\/]+$/, '');
  const i = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  // "C:\\Users" → "C:\\"; a drive root stays where it is.
  return i <= 2 ? `${trimmed.slice(0, 2)}\\` : trimmed.slice(0, i);
};

/** This machine, through main's localfs channels. Deleting moves to the trash. */
export function localSource(api: {
  home(): Promise<string>;
  resolve(path: string, from?: string): Promise<string>;
  list(path: string): Promise<FileListing>;
  mkdir(path: string): Promise<void>;
  touch(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  trash(paths: string[]): Promise<void>;
}): FileSource {
  return {
    side: 'local',
    home: () => api.home(),
    resolve: (typed, from) => api.resolve(typed, from),
    list: path => api.list(path),
    mkdir: path => api.mkdir(path),
    touch: path => api.touch(path),
    rename: (from, to) => api.rename(from, to),
    remove: paths => api.trash(paths),
    join: localJoin,
    parent: localParent
  };
}

/** A name the user typed for a new or renamed entry: one path component. */
export function validName(name: string): string | null {
  const n = name.trim();
  if (!n || n === '.' || n === '..' || /[/\\\0]/.test(n)) return null;
  return n;
}

/** The payload of a drag between the two panes. */
export const DRAG_TYPE = 'application/x-darang-sftp';
export interface DragPayload {
  tabId: string;
  from: FileSource['side'];
  paths: string[];
}
