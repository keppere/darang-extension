import type { LocalTableDef } from '@host/shared/localTables';

// Trusting a server is a property of the machine that verified it, so both tables are per device: never synced, not
// scoped by userId, and kept on a master-key reset (they hold no secret).
export const SSH_LOCAL_TABLES: readonly LocalTableDef[] = [
  {
    // Host keys the user has trusted (trust on first use), one row per (host, port, key type) like OpenSSH's
    // known_hosts.
    name: 'ssh_known_hosts',
    ddl: `
      CREATE TABLE IF NOT EXISTS ssh_known_hosts (
        host        TEXT NOT NULL,
        port        INTEGER NOT NULL,
        keyType     TEXT NOT NULL,
        keyBase64   TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        addedAt     TEXT NOT NULL,
        PRIMARY KEY (host, port, keyType)
      );`
  },
  {
    // Keys revoked in ~/.ssh/known_hosts (@revoked): never accepted for any host, whatever is trusted. Mirrors the
    // file's revocations on each import.
    name: 'ssh_revoked_keys',
    ddl: `
      CREATE TABLE IF NOT EXISTS ssh_revoked_keys (
        keyBase64   TEXT PRIMARY KEY,
        keyType     TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        addedAt     TEXT NOT NULL
      );`
  }
];
