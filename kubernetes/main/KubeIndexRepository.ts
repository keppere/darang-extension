import type { KubeIndexEntry, KubeIndexHit } from '@ext/kubernetes/shared/types';
import { getLocalDb } from '@host/main/localDatabase';

/**
 * The names of what each saved cluster holds (`kube_index`), for the launcher's search. Local only and never
 * synced, so it needs no tombstones: a cluster's rows go with the cluster (`SealedConnectionStore.remove`,
 * `MasterKeyService`). A flat row per object, so search is one query rather than a walk of the tree.
 */
const INSERT_BATCH = 500;

/** `%`, `_` and the escape itself, so a name with them in it is matched as typed. */
const escapeLike = (term: string) => term.replace(/[\\%_]/g, c => `\\${c}`);

export const KubeIndexRepository = {
  /** Replace everything known about one cluster with what was just read. */
  replace(
    userId: string,
    connectionId: string,
    entries: readonly KubeIndexEntry[],
    now = Date.now()
  ): void {
    const db = getLocalDb();
    const insert = db.prepare(
      `INSERT OR REPLACE INTO kube_index
         (userId, connectionId, grp, version, resource, kind, namespace, name, indexedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.transaction(() => {
      db.prepare('DELETE FROM kube_index WHERE userId = ? AND connectionId = ?').run(
        userId,
        connectionId
      );
      for (let i = 0; i < entries.length; i += INSERT_BATCH) {
        for (const e of entries.slice(i, i + INSERT_BATCH)) {
          insert.run(
            userId,
            connectionId,
            e.group,
            e.version,
            e.resource,
            e.kind,
            e.namespace ?? '',
            e.name,
            now
          );
        }
      }
      db.prepare(
        `INSERT OR REPLACE INTO kube_index_runs (userId, connectionId, indexedAt, count) VALUES (?, ?, ?, ?)`
      ).run(userId, connectionId, now, entries.length);
    })();
  },

  /** When the cluster's index was last read, or null when it never has been. */
  lastRun(userId: string, connectionId: string): number | null {
    const row = getLocalDb()
      .prepare('SELECT indexedAt FROM kube_index_runs WHERE userId = ? AND connectionId = ?')
      .get(userId, connectionId) as { indexedAt: number } | undefined;
    return row?.indexedAt ?? null;
  },

  /**
   * Objects whose name, kind or namespace contain every word of `query`, best first: a name that starts with
   * the first word, then shorter names. Only clusters that still exist and are not deleted.
   */
  search(userId: string, query: string, limit = 50): KubeIndexHit[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return [];
    const where = terms
      .map(() => `lower(k.name || ' ' || k.kind || ' ' || k.namespace) LIKE ? ESCAPE '\\'`)
      .join(' AND ');
    const rows = getLocalDb()
      .prepare(
        `SELECT k.connectionId, c.name AS clusterName, k.grp, k.version, k.resource, k.kind, k.namespace, k.name, k.indexedAt
           FROM kube_index k
           JOIN connections c ON c.id = k.connectionId AND c.userId = k.userId AND c.isDeleted = 0
          WHERE k.userId = ? AND ${where}
          ORDER BY (lower(k.name) LIKE ? ESCAPE '\\') DESC, length(k.name), k.name
          LIMIT ?`
      )
      .all(
        userId,
        ...terms.map(t => `%${escapeLike(t)}%`),
        `${escapeLike(terms[0])}%`,
        limit
      ) as Array<{
      connectionId: string;
      clusterName: string;
      grp: string;
      version: string;
      resource: string;
      kind: string;
      namespace: string;
      name: string;
      indexedAt: number;
    }>;
    return rows.map(r => ({
      clusterId: r.connectionId,
      clusterName: r.clusterName,
      group: r.grp,
      version: r.version,
      resource: r.resource,
      kind: r.kind,
      ...(r.namespace ? { namespace: r.namespace } : {}),
      name: r.name,
      indexedAt: r.indexedAt
    }));
  }
};
