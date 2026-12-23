// ──────────────────────────────────────────────
// The real main-process pieces behind `createKubeAccess`: who is signed in, which saved cluster, whether its
// credential plugin is approved, the shared worker, the local kubectl. Imported only when a cluster is opened.
// ──────────────────────────────────────────────

import type { RemoteAccessFailure } from '@host/main/aiTools';
import type { KubeClusterHandle } from './kubeAccess';
import { KubeAccessError } from './kubeAccess';
import { errorMessage } from '@shared/utils/errors';

type Opened =
  | { ok: true; cluster: KubeClusterHandle }
  | { ok: false; kind: RemoteAccessFailure; error: string };

/**
 * Who has a cluster open for the assistant right now, and whether the assistant was the one that started its worker.
 * A cluster the app already had open is never closed by the assistant; one the assistant opened is closed when the
 * last access to it is released, unless a window has started watching it or reading from it in the meantime.
 */
const leases = new Map<string, { count: number; openedHere: boolean }>();

export async function openSavedCluster(clusterId: string): Promise<Opened> {
  const { requireUserId, secretKeyService } = await import('@host/main/sealedConnections');
  const userId = await requireUserId();

  const secretKey = await secretKeyService.getSecretKey();
  if (!secretKey) {
    return { ok: false, kind: 'locked', error: 'Unlock your master secret key in Darang first.' };
  }

  const [
    access,
    { ensureOpen, ClusterOpenError },
    { kubeSessions, kubectlRunner, terminalManager },
    { KubeLocalFlagRepository },
    { IN_PROCESS_OWNER, listenInProcess }
  ] = await Promise.all([
    import('../clusterAccess'),
    import('../clusterSession'),
    import('../kubeSessions'),
    import('../KubeLocalFlagRepository'),
    import('../inProcess')
  ]);
  let fields: Awaited<ReturnType<typeof access.openFields>>;
  let clusterName: string;
  try {
    const row = access.requireClusterRow(userId, clusterId);
    clusterName = row.name;
    fields = await access.openFields(userId, secretKey, row);
  } catch (err) {
    const message = errorMessage(err);
    return /no longer exists/.test(message)
      ? { ok: false, kind: 'not-found', error: message }
      : { ok: false, kind: 'locked', error: message };
  }

  // Take the lease BEFORE the await: two turns opening the same cluster at once share one lease, so the first
  // to finish cannot close the session under the second (agy review B).
  const lease = leases.get(clusterId) ?? { count: 0, openedHere: !kubeSessions.has(clusterId) };
  leases.set(clusterId, lease);
  lease.count++;
  const giveBack = () => {
    lease.count--;
    if (lease.count <= 0) leases.delete(clusterId);
  };
  try {
    // The same open the page uses: a credential plugin nobody approved stops here, and nothing is started.
    await ensureOpen(userId, clusterId);
  } catch (err) {
    giveBack();
    const message = errorMessage(err);
    if (err instanceof ClusterOpenError && err.kind === 'needs-user') {
      return {
        ok: false,
        kind: 'needs-user',
        error: `${message} Approve this cluster's credential plugin once in Darang, then ask again.`
      };
    }
    return { ok: false, kind: 'unreachable', error: message };
  }

  let released = false;

  return {
    ok: true,
    cluster: {
      sessions: kubeSessions,
      name: clusterName,
      environment: fields.environment,
      readOnly: !!fields.readOnly,
      kubectlEnabled: () => KubeLocalFlagRepository.isSet(userId, clusterId, 'kubectl'),
      async startKubectl(args, onEvent) {
        if (!kubectlRunner.installed()) {
          throw new KubeAccessError(
            'needs-user',
            'kubectl is not installed (or not on your PATH). Install it from the cluster’s kubectl tab first.'
          );
        }
        const prepared = await access.prepareCluster(userId, clusterId);
        // kubectl runs the cluster's credential plugin itself, so it must be one this device was told to trust.
        if (!access.isExecTrusted(userId, clusterId, prepared.exec)) {
          throw new KubeAccessError(
            'needs-user',
            'This cluster uses a credential plugin you have not approved on this device yet. Approve it once in Darang.'
          );
        }
        const streamId = kubectlRunner.start(
          IN_PROCESS_OWNER,
          clusterId,
          prepared.kubeconfig,
          args
        );
        const unlisten = listenInProcess(streamId, onEvent);
        return {
          stop: () => {
            kubectlRunner.stop(IN_PROCESS_OWNER, streamId);
            unlisten();
          }
        };
      },
      release() {
        if (released) return;
        released = true;
        const current = leases.get(clusterId);
        if (!current) return;
        current.count--;
        if (current.count > 0) return;
        leases.delete(clusterId);
        // The way the page lets a cluster go (`kube:disconnect`), but only for a worker we started and no window has taken up.
        if (
          current.openedHere &&
          kubeSessions.has(clusterId) &&
          !kubeSessions.isWatchedOrVisible(clusterId) &&
          !kubectlRunner.runningFor(clusterId)
        ) {
          terminalManager.closeForCluster(clusterId);
          kubeSessions.close(clusterId);
        }
      }
    }
  };
}
