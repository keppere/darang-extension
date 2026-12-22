import type { LocalTableDef } from '@host/shared/localTables';

// Every table is local to this device and never synced, scoped by the owner (`userId`) and tied to a saved cluster:
// its rows go when the cluster is deleted, and on a master-key reset, which destroys the cluster rows.
const WITH_CLUSTER = { column: 'connectionId', userScoped: true } as const;

export const KUBE_LOCAL_TABLES: readonly LocalTableDef[] = [
  {
    // Credential plugins this device has been told to run. A kubeconfig names a
    // command to run to get a token, and a synced kubeconfig can arrive from another device, so each command is
    // approved once per device and per cluster: the hash covers command, args, env and apiVersion, so changing any of
    // them asks again.
    name: 'kube_exec_trust',
    purgeWithConnection: WITH_CLUSTER,
    ddl: `
      CREATE TABLE IF NOT EXISTS kube_exec_trust (
        userId       TEXT NOT NULL,
        connectionId TEXT NOT NULL,
        hash         TEXT NOT NULL,
        command      TEXT NOT NULL,
        trustedAt    TEXT NOT NULL,
        PRIMARY KEY (userId, connectionId, hash)
      );`
  },
  {
    // Names of what each saved cluster holds, for the launcher's search. Like schema_index, but kept apart because a
    // cluster's kinds are open-ended (custom resources). Secrets are never read into it.
    name: 'kube_index',
    purgeWithConnection: WITH_CLUSTER,
    ddl: `
      CREATE TABLE IF NOT EXISTS kube_index (
        userId       TEXT NOT NULL,
        connectionId TEXT NOT NULL,
        grp          TEXT NOT NULL,
        version      TEXT NOT NULL,
        resource     TEXT NOT NULL,
        kind         TEXT NOT NULL,
        namespace    TEXT NOT NULL DEFAULT '',
        name         TEXT NOT NULL,
        indexedAt    INTEGER NOT NULL,
        PRIMARY KEY (userId, connectionId, grp, resource, namespace, name)
      );
      CREATE INDEX IF NOT EXISTS idx_kube_index_name ON kube_index(userId, name COLLATE NOCASE);`
  },
  {
    name: 'kube_index_runs',
    purgeWithConnection: WITH_CLUSTER,
    ddl: `
      CREATE TABLE IF NOT EXISTS kube_index_runs (
        userId       TEXT NOT NULL,
        connectionId TEXT NOT NULL,
        indexedAt    INTEGER NOT NULL,
        count        INTEGER NOT NULL,
        PRIMARY KEY (userId, connectionId)
      );`
  },
  {
    // Port forwards a person keeps to start again.
    name: 'kube_forwards',
    purgeWithConnection: WITH_CLUSTER,
    ddl: `
      CREATE TABLE IF NOT EXISTS kube_forwards (
        userId       TEXT NOT NULL,
        connectionId TEXT NOT NULL,
        id           TEXT NOT NULL,
        name         TEXT NOT NULL,
        target       TEXT NOT NULL,
        pairs        TEXT NOT NULL,
        updatedAt    TEXT NOT NULL,
        PRIMARY KEY (userId, connectionId, id)
      );`
  },
  {
    // A cluster's per-device switches (the local kubectl shell, the local terminal).
    name: 'kube_local_flags',
    purgeWithConnection: WITH_CLUSTER,
    ddl: `
      CREATE TABLE IF NOT EXISTS kube_local_flags (
        userId       TEXT NOT NULL,
        connectionId TEXT NOT NULL,
        flag         TEXT NOT NULL,
        setAt        TEXT NOT NULL,
        PRIMARY KEY (userId, connectionId, flag)
      );`
  }
];
