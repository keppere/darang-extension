import { getLocalDb } from '@host/main/localDatabase';

/** Picked in a dialog of this run that was not saved yet. */
const picked = new Set<string>();

function add(ownerId: string, path: string): void {
  getLocalDb()
    .prepare(
      `INSERT INTO http_file_grants (ownerId, path, grantedAt) VALUES (?, ?, ?)
       ON CONFLICT (ownerId, path) DO UPDATE SET grantedAt = excluded.grantedAt`
    )
    .run(ownerId, path, new Date().toISOString());
}

/**
 * The files the user picked on this device, per request or environment (the `http_file_grants` table). Only the system's
 * file dialog adds to them: a path the window sends is a claim, not a permission.
 */
export const FileGrants = {
  pathsOf(ownerId: string): string[] {
    const rows = getLocalDb()
      .prepare('SELECT path FROM http_file_grants WHERE ownerId = ?')
      .all(ownerId) as { path: string }[];
    return rows.map(({ path }) => path);
  },

  /** Notes a pick. Without an owner, it waits for the environment it is saved with. */
  pick(path: string, ownerId: string | undefined): void {
    if (ownerId === undefined) picked.add(path);
    else add(ownerId, path);
  },

  /** What an environment that is being edited may use. */
  whileEditing: (environmentId: string | undefined): string[] => [
    ...picked,
    ...(environmentId === undefined ? [] : FileGrants.pathsOf(environmentId))
  ],

  /** Grants a saved environment those of its files that were picked. */
  save(environmentId: string, paths: readonly string[]): void {
    for (const path of paths) if (picked.has(path)) add(environmentId, path);
  }
};
