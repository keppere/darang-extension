import { getLocalDb } from '@host/main/localDatabase';

/** Picked in a dialog of this run that was not saved yet. */
const picked = new Set<string>();

/** A request can never be named like an environment, and send the key that one connects with. */
const requestOwner = (requestId: string): string => `request:${requestId}`;

function add(ownerId: string, path: string): void {
  getLocalDb()
    .prepare(
      `INSERT INTO http_file_grants (ownerId, path, grantedAt) VALUES (?, ?, ?)
       ON CONFLICT (ownerId, path) DO UPDATE SET grantedAt = excluded.grantedAt`
    )
    .run(ownerId, path, new Date().toISOString());
}

function pathsOf(ownerId: string): string[] {
  const rows = getLocalDb()
    .prepare('SELECT path FROM http_file_grants WHERE ownerId = ?')
    .all(ownerId) as { path: string }[];
  return rows.map(({ path }) => path);
}

/**
 * The files the user picked on this device, per request or environment (the `http_file_grants` table). Only the system's
 * file dialog adds to them: a path the window sends is a claim, not a permission.
 */
export const FileGrants = {
  ofRequest: (requestId: string): string[] => pathsOf(requestOwner(requestId)),
  ofEnvironment: (environmentId: string): string[] => pathsOf(environmentId),

  /** Notes a pick. Without a request, it waits for the environment it is saved with. */
  pick(path: string, requestId: string | undefined): void {
    if (requestId === undefined) picked.add(path);
    else add(requestOwner(requestId), path);
  },

  /** What an environment that is being edited may use. */
  whileEditing: (environmentId: string | undefined): string[] => [
    ...picked,
    ...(environmentId === undefined ? [] : pathsOf(environmentId))
  ],

  /** Grants a saved environment those of its files that were picked, and takes back what it no longer uses. */
  save(environmentId: string, paths: readonly string[]): void {
    const drop = getLocalDb().prepare(
      'DELETE FROM http_file_grants WHERE ownerId = ? AND path = ?'
    );
    for (const path of pathsOf(environmentId)) {
      if (!paths.includes(path)) drop.run(environmentId, path);
    }
    for (const path of paths) if (picked.has(path)) add(environmentId, path);
    // The next environment is asked again.
    picked.clear();
  }
};
