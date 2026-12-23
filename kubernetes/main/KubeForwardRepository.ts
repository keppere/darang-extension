import { randomUUID } from 'node:crypto';
import type {
  KubeForwardPair,
  KubeForwardTarget,
  KubeSavedForward
} from '@ext/kubernetes/shared/types';
import { getLocalDb } from '@host/main/localDatabase';

const MAX_PER_CLUSTER = 50;

interface Row {
  id: string;
  name: string;
  target: string;
  pairs: string;
}

const fromRow = (row: Row): KubeSavedForward => ({
  id: row.id,
  name: row.name,
  target: JSON.parse(row.target) as KubeForwardTarget,
  pairs: JSON.parse(row.pairs) as KubeForwardPair[]
});

/**
 * Port forwards a person keeps to start again (`kube_forwards`). Local to this device and never synced: a port
 * on one machine means nothing on another. Rows go with their connection (`SealedConnectionStore.remove`,
 * `MasterKeyService`).
 */
export const KubeForwardRepository = {
  list(userId: string, connectionId: string): KubeSavedForward[] {
    const rows = getLocalDb()
      .prepare(
        'SELECT id, name, target, pairs FROM kube_forwards WHERE userId = ? AND connectionId = ? ORDER BY name COLLATE NOCASE'
      )
      .all(userId, connectionId) as Row[];
    return rows.flatMap(row => {
      try {
        return [fromRow(row)];
      } catch {
        return []; // a row this version cannot read is left alone, not shown
      }
    });
  },

  /** Insert or replace; returns the saved forward. */
  save(
    userId: string,
    connectionId: string,
    forward: Omit<KubeSavedForward, 'id'> & { id?: string }
  ): KubeSavedForward {
    const db = getLocalDb();
    const id = forward.id || randomUUID();
    const exists = db
      .prepare('SELECT 1 FROM kube_forwards WHERE userId = ? AND connectionId = ? AND id = ?')
      .get(userId, connectionId, id);
    if (!exists) {
      const { n } = db
        .prepare('SELECT COUNT(*) AS n FROM kube_forwards WHERE userId = ? AND connectionId = ?')
        .get(userId, connectionId) as { n: number };
      if (n >= MAX_PER_CLUSTER) {
        throw new Error(`A cluster keeps at most ${MAX_PER_CLUSTER} saved forwards.`);
      }
    }
    db.prepare(
      `INSERT INTO kube_forwards (userId, connectionId, id, name, target, pairs, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (userId, connectionId, id) DO UPDATE SET
         name = excluded.name, target = excluded.target, pairs = excluded.pairs, updatedAt = excluded.updatedAt`
    ).run(
      userId,
      connectionId,
      id,
      forward.name,
      JSON.stringify(forward.target),
      JSON.stringify(forward.pairs),
      new Date().toISOString()
    );
    return { id, name: forward.name, target: forward.target, pairs: forward.pairs };
  },

  remove(userId: string, connectionId: string, id: string): void {
    getLocalDb()
      .prepare('DELETE FROM kube_forwards WHERE userId = ? AND connectionId = ? AND id = ?')
      .run(userId, connectionId, id);
  }
};
