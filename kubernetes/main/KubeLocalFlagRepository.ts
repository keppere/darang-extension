import { getLocalDb } from '@host/main/localDatabase';

/** The switches of a cluster that belong to this device only, and are never synced. */
export type KubeLocalFlag = 'kubectl' | 'terminal';

/**
 * A per-device opt-in for a cluster (`kube_local_flags`): enabling the local kubectl shell on one device must not
 * enable it on another that syncs the same cluster, because it writes credentials to disk there.
 */
export const KubeLocalFlagRepository = {
  isSet(userId: string, connectionId: string, flag: KubeLocalFlag): boolean {
    return !!getLocalDb()
      .prepare('SELECT 1 FROM kube_local_flags WHERE userId = ? AND connectionId = ? AND flag = ?')
      .get(userId, connectionId, flag);
  },

  set(userId: string, connectionId: string, flag: KubeLocalFlag, on: boolean): void {
    const db = getLocalDb();
    if (!on) {
      db.prepare(
        'DELETE FROM kube_local_flags WHERE userId = ? AND connectionId = ? AND flag = ?'
      ).run(userId, connectionId, flag);
      return;
    }
    db.prepare(
      `INSERT INTO kube_local_flags (userId, connectionId, flag, setAt) VALUES (?, ?, ?, ?)
       ON CONFLICT (userId, connectionId, flag) DO UPDATE SET setAt = excluded.setAt`
    ).run(userId, connectionId, flag, new Date().toISOString());
  }
};
