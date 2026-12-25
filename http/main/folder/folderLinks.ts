import { getLocalDb } from '@host/main/localDatabase';
import type { FolderLink } from '@ext/http/shared/folder/folder.types';
import type { CollectionText } from './folderDesk';

export interface StoredLink {
  path: string;
  /** The collection as both sides had it at the last write or read. */
  base?: CollectionText;
}

interface LinkRow {
  collectionId: string;
  path: string;
  baseName: string | null;
  baseContent: string | null;
}

/** Which folder of this device a collection is kept in (the `http_folder_links` table). It is never synced. */
export const FolderLinks = {
  /** Also forgets those of collections that were deleted, with the copy of them that is kept here. */
  list(): FolderLink[] {
    const db = getLocalDb();
    db.prepare(
      'DELETE FROM http_folder_links WHERE collectionId NOT IN (SELECT id FROM documents WHERE isDeleted = 0)'
    ).run();
    return db.prepare('SELECT collectionId, path FROM http_folder_links').all() as FolderLink[];
  },

  find(collectionId: string): StoredLink | undefined {
    const row = getLocalDb()
      .prepare('SELECT * FROM http_folder_links WHERE collectionId = ?')
      .get(collectionId) as LinkRow | undefined;
    if (!row) return undefined;
    const { path, baseName, baseContent } = row;
    return {
      path,
      base:
        baseName === null || baseContent === null
          ? undefined
          : { name: baseName, content: baseContent }
    };
  },

  save(collectionId: string, { path, base }: StoredLink): void {
    getLocalDb()
      .prepare(
        `INSERT INTO http_folder_links (collectionId, path, baseName, baseContent) VALUES (?, ?, ?, ?)
         ON CONFLICT (collectionId) DO UPDATE SET
           path = excluded.path, baseName = excluded.baseName, baseContent = excluded.baseContent`
      )
      .run(collectionId, path, base?.name ?? null, base?.content ?? null);
  },

  remove(collectionId: string): void {
    getLocalDb().prepare('DELETE FROM http_folder_links WHERE collectionId = ?').run(collectionId);
  }
};
