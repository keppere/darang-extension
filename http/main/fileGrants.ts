import { getLocalDb } from '@host/main/localDatabase';

/** The files the user picked on this device, per request or environment (the `http_file_grants` table). */
export const FileGrants = {
  pathsOf(ownerId: string): string[] {
    const rows = getLocalDb()
      .prepare('SELECT path FROM http_file_grants WHERE ownerId = ?')
      .all(ownerId) as { path: string }[];
    return rows.map(({ path }) => path);
  },

  add(ownerId: string, path: string): void {
    getLocalDb()
      .prepare(
        `INSERT INTO http_file_grants (ownerId, path, grantedAt) VALUES (?, ?, ?)
         ON CONFLICT (ownerId, path) DO UPDATE SET grantedAt = excluded.grantedAt`
      )
      .run(ownerId, path, new Date().toISOString());
  }
};
