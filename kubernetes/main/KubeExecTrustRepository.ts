import { getLocalDb } from '@host/main/localDatabase';

/**
 * Credential plugins this device has been told it may run for a cluster (`kube_exec_trust`).
 * Per device, never synced, and keyed on a hash of everything the plugin is told to run
 * (see `describeExec`), so a kubeconfig that changes its command is asked about again.
 * Rows go with their connection (`SealedConnectionStore.remove`, `MasterKeyService`).
 */
export const KubeExecTrustRepository = {
  isTrusted(userId: string, connectionId: string, hash: string): boolean {
    return !!getLocalDb()
      .prepare('SELECT 1 FROM kube_exec_trust WHERE userId = ? AND connectionId = ? AND hash = ?')
      .get(userId, connectionId, hash);
  },

  trust(userId: string, connectionId: string, hash: string, command: string): void {
    getLocalDb()
      .prepare(
        `INSERT INTO kube_exec_trust (userId, connectionId, hash, command, trustedAt)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (userId, connectionId, hash) DO UPDATE SET trustedAt = excluded.trustedAt`
      )
      .run(userId, connectionId, hash, command, new Date().toISOString());
  },

  /**
   * Withdraw the approvals for a cluster whose credentials were replaced, except `keepHash`: the plugin the
   * new credentials name, which the user may have approved while testing them in the dialog.
   */
  clearExcept(userId: string, connectionId: string, keepHash?: string): void {
    getLocalDb()
      .prepare(
        'DELETE FROM kube_exec_trust WHERE userId = ? AND connectionId = ? AND hash IS NOT ?'
      )
      .run(userId, connectionId, keepHash ?? null);
  }
};
