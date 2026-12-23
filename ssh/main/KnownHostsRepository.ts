import { getLocalDb } from '@host/main/localDatabase';
import type { SshKnownHost } from '@ext/ssh/shared/types';

/**
 * Trusted SSH host keys (the `ssh_known_hosts` table). Per device, never
 * synced — see the table's comment in LocalDatabase.ts.
 *
 * Host names are matched as typed, lower-cased: `db.example.com` and its IP
 * are different entries, as they are in OpenSSH's known_hosts.
 */
export const KnownHostsRepository = {
  /** The host's trusted keys, followed by every revoked key (flagged `revoked`). */
  lookup(host: string, port: number): SshKnownHost[] {
    const trusted = getLocalDb()
      .prepare('SELECT * FROM ssh_known_hosts WHERE host = ? AND port = ? ORDER BY addedAt')
      .all(normalizeHost(host), port) as SshKnownHost[];
    return [...trusted, ...this.listRevoked()];
  },

  listRevoked(): SshKnownHost[] {
    const rows = getLocalDb()
      .prepare('SELECT * FROM ssh_revoked_keys ORDER BY addedAt')
      .all() as Array<Omit<SshKnownHost, 'host' | 'port' | 'revoked'>>;
    return rows.map(r => ({ ...r, host: '*', port: 0, revoked: true }));
  },

  /** Replace the revocation list with `keys` — the file's current @revoked lines. */
  setRevoked(keys: Array<Pick<SshKnownHost, 'keyType' | 'keyBase64' | 'fingerprint'>>): void {
    const db = getLocalDb();
    const insert = db.prepare(
      `INSERT INTO ssh_revoked_keys (keyBase64, keyType, fingerprint, addedAt)
       VALUES (?, ?, ?, ?) ON CONFLICT (keyBase64) DO NOTHING`
    );
    // A revoked key stops being trusted anywhere it was.
    const untrust = db.prepare('DELETE FROM ssh_known_hosts WHERE keyBase64 = ?');
    db.transaction(() => {
      db.prepare('DELETE FROM ssh_revoked_keys').run();
      const now = new Date().toISOString();
      for (const k of keys) {
        insert.run(k.keyBase64, k.keyType, k.fingerprint, now);
        untrust.run(k.keyBase64);
      }
    })();
  },

  /**
   * Trust a key for a (host, port, type) that has none yet. Never replaces a
   * trusted key: a changed key is refused in the worker, and the old one has
   * to be removed here explicitly (`remove`) before a new one can be saved.
   * A revoked key is never saved.
   */
  save(entry: Omit<SshKnownHost, 'addedAt'>): void {
    const revoked = getLocalDb()
      .prepare('SELECT 1 FROM ssh_revoked_keys WHERE keyBase64 = ?')
      .get(entry.keyBase64);
    if (revoked) return;
    getLocalDb()
      .prepare(
        `INSERT INTO ssh_known_hosts (host, port, keyType, keyBase64, fingerprint, addedAt)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (host, port, keyType) DO NOTHING`
      )
      .run(
        normalizeHost(entry.host),
        entry.port,
        entry.keyType,
        entry.keyBase64,
        entry.fingerprint,
        new Date().toISOString()
      );
  },

  list(): SshKnownHost[] {
    return getLocalDb()
      .prepare('SELECT * FROM ssh_known_hosts ORDER BY host, port, keyType')
      .all() as SshKnownHost[];
  },

  remove(host: string, port: number, keyType?: string): number {
    const db = getLocalDb();
    const result = keyType
      ? db
          .prepare('DELETE FROM ssh_known_hosts WHERE host = ? AND port = ? AND keyType = ?')
          .run(normalizeHost(host), port, keyType)
      : db
          .prepare('DELETE FROM ssh_known_hosts WHERE host = ? AND port = ?')
          .run(normalizeHost(host), port);
    return result.changes;
  }
};

function normalizeHost(host: string): string {
  return host.trim().toLowerCase();
}
