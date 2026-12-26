import { createHash } from 'node:crypto';
import { getLocalDb } from '@host/main/localDatabase';

const hashOf = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** The scripts the user wrote here or agreed to (the `http_allowed_scripts` table). A changed script is another one. */
export const AllowedScripts = {
  has: (text: string): boolean =>
    getLocalDb().prepare('SELECT 1 FROM http_allowed_scripts WHERE hash = ?').get(hashOf(text)) !==
    undefined,

  add(texts: readonly string[]): void {
    const insert = getLocalDb().prepare(
      'INSERT OR IGNORE INTO http_allowed_scripts (hash, allowedAt) VALUES (?, ?)'
    );
    for (const text of texts) insert.run(hashOf(text), new Date().toISOString());
  }
};
