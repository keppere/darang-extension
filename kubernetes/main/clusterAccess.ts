import type { KubeConnectResult, KubeExecPlugin } from '@ext/kubernetes/shared/types';
import { KUBE_CONNECTION_KIND } from '@ext/kubernetes/shared/types';
import {
  secretKeyService,
  SealedConnectionStore,
  type SealedConnectionRow
} from '@host/main/sealedConnections';
import { KubeExecTrustRepository } from './KubeExecTrustRepository';
import { isLocalOnlyCluster, type KubeClusterFields } from './clusterStore';
import {
  buildMinimalConfig,
  describeExec,
  parseKubeconfig,
  readKubeconfigFile
} from './kubeconfig';
import { errorMessage } from '@shared/utils/errors';

/** A saved cluster, opened, ready to be connected to. */
export interface PreparedCluster {
  row: SealedConnectionRow;
  fields: KubeClusterFields;
  /** The kubeconfig to connect with: the linked file's current one, else the sealed copy. */
  kubeconfig: string;
  /** The credential plugin it names, if any. */
  exec?: KubeExecPlugin;
  /** A note for the user, e.g. that the file could not be read and the saved copy is in use. */
  note?: string;
  /** The linked file's credentials differ from the sealed copy; see {@link persistRefreshed}. */
  refreshed: boolean;
}

export async function requireSecretKey(): Promise<string> {
  const secretKey = await secretKeyService.getSecretKey();
  if (!secretKey) throw new Error('Unlock your master secret key first.');
  return secretKey;
}

export function requireClusterRow(userId: string, id: string): SealedConnectionRow {
  const row = SealedConnectionStore.list(userId, { only: KUBE_CONNECTION_KIND }).find(
    r => r.id === id
  );
  if (!row) throw new Error('This cluster no longer exists.');
  return row;
}

/** The saved cluster's sealed fields, opened with the master key. */
export async function openFields(
  userId: string,
  secretKey: string,
  row: SealedConnectionRow
): Promise<KubeClusterFields> {
  // The classifier matters: decrypting re-checks the row's local-only flag and writes a correction. A
  // loopback cluster read as "not local" lost the flag while staying clean, so no push picked it up and the
  // next pull deleted it as removed on another device.
  const result = await SealedConnectionStore.decryptAsync<KubeClusterFields>(
    userId,
    [row],
    secretKey,
    isLocalOnlyCluster
  );
  const opened = result?.opened[0];
  if (!opened) throw new Error('This cluster could not be opened with your master key.');
  return opened.fields;
}

/**
 * What to connect to a saved cluster with. A cluster linked to a file reads its credentials from the file
 * each time (they rotate); when that works and differs, the sealed copy is refreshed so other devices get
 * the new one at the next sync. When it does not work, the sealed copy is used.
 */
export async function prepareCluster(userId: string, id: string): Promise<PreparedCluster> {
  const secretKey = await requireSecretKey();
  const row = requireClusterRow(userId, id);
  const fields = await openFields(userId, secretKey, row);
  let kubeconfig = fields.kubeconfig;
  let refreshed = false;
  let note: string | undefined;

  if (fields.linkedFile) {
    try {
      const file = readKubeconfigFile(fields.linkedFile);
      const fresh = buildMinimalConfig(parseKubeconfig(file.text), fields.contextName, {
        fromFile: true,
        baseDir: file.baseDir
      });
      if (fresh.yaml !== fields.kubeconfig) {
        kubeconfig = fresh.yaml;
        refreshed = true;
      }
    } catch (err) {
      note = `Could not read ${fields.linkedFile} (${errorMessage(err)}). Using the saved copy.`;
    }
  }

  const exec = describeExec(userOf(kubeconfig));
  return {
    row,
    fields,
    kubeconfig,
    refreshed,
    ...(exec ? { exec } : {}),
    ...(note ? { note } : {})
  };
}

/**
 * Keep what the linked file said, as the sealed copy, so the cluster's other devices get it at the next
 * sync. Only once the cluster's credential plugin (if the file now names one) is trusted: a file that
 * has been changed to run a different command must not become the saved credentials, and be synced,
 * before anyone has been asked.
 */
export async function persistRefreshed(userId: string, prepared: PreparedCluster): Promise<void> {
  if (!prepared.refreshed) return;
  const { row, fields, kubeconfig } = prepared;
  await SealedConnectionStore.update(userId, await requireSecretKey(), {
    id: row.id,
    name: row.name,
    kind: KUBE_CONNECTION_KIND,
    config: { ...fields, kubeconfig } as unknown as Record<string, unknown>,
    projectIds: row.projects.map(p => p.id),
    localOnly: isLocalOnlyCluster({ ...fields, kubeconfig })
  });
}

/** The `user:` mapping of a minimal kubeconfig, for {@link describeExec}. */
function userOf(kubeconfig: string): Record<string, unknown> | undefined {
  const doc = parseKubeconfig(kubeconfig);
  const user = doc.users?.[0]?.user;
  return user && typeof user === 'object' ? (user as Record<string, unknown>) : undefined;
}

/** The credential plugin of a minimal kubeconfig, or nothing. */
export function execOf(kubeconfig: string): KubeExecPlugin | undefined {
  return describeExec(userOf(kubeconfig));
}

/** Whether this user has told this device that this cluster's credential plugin may run. */
export function isExecTrusted(
  userId: string,
  id: string,
  exec: KubeExecPlugin | undefined
): boolean {
  return !exec || KubeExecTrustRepository.isTrusted(userId, id, exec.hash);
}

/** The result of a connect that stopped to ask whether a credential plugin may run. */
export function needsApproval(exec: KubeExecPlugin): KubeConnectResult {
  return {
    ok: false,
    steps: [
      { id: 'config', label: 'Kubeconfig read', state: 'ok' },
      {
        id: 'plugin',
        label: 'Credential plugin needs your approval',
        state: 'needs-approval',
        detail: [exec.command, ...exec.args].join(' ')
      }
    ],
    pendingExec: { command: exec.command, args: exec.args, env: exec.env, hash: exec.hash }
  };
}
