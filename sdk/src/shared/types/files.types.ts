// A folder listing, local or remote: the local file pane (`localfs:list`) and the extensions' remote ones share it.

/** One entry of a folder listing — remote (SFTP) or local. */
export interface FileEntry {
  name: string;
  /** What it is. A symbolic link is `link`; `linkTo` says what it points at. */
  kind: 'dir' | 'file' | 'link' | 'other';
  /** A link's target kind; null when it points nowhere. */
  linkTo?: 'dir' | 'file' | 'other' | null;
  /** Bytes. */
  size: number;
  /** Epoch ms. */
  mtime: number;
  /** Permission bits (mode & 0o7777). */
  mode: number;
  /** The owning user's name where the server gives one (SFTP `longname`), else the uid. */
  owner: string;
}

export interface FileListing {
  entries: FileEntry[];
  /** Too many entries to list them all; `entries` holds the first ones. */
  truncated: boolean;
  /** How many entries the folder holds (`.` and `..` left out), when the listing was capped. */
  total?: number;
}
