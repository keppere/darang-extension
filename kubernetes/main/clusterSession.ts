import type { KubeConnectResult } from '@ext/kubernetes/shared/types';
import { kubeSessions } from './kubeSessions';
import { KubeIndexRepository } from './KubeIndexRepository';
import {
  isExecTrusted,
  needsApproval,
  persistRefreshed,
  prepareCluster,
  requireClusterRow
} from './clusterAccess';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('kube');

/**
 * Why a cluster could not be opened, for a caller that wants to tell "the person has to do something" (an
 * unapproved credential plugin) from "the cluster did not answer". The message is the one the page has always shown.
 */
export class ClusterOpenError extends Error {
  constructor(
    message: string,
    readonly kind: 'needs-user' | 'unreachable'
  ) {
    super(message);
    this.name = 'ClusterOpenError';
  }
}

/** Connects in flight, by cluster id: a second caller waits for the first instead of starting its own. */
const connecting = new Map<string, Promise<KubeConnectResult>>();

/**
 * Open the cluster in its worker if it is not open yet, and say how that went. Stops, without starting
 * anything, to ask for approval of a credential plugin this device has not been told to trust.
 *
 * One connect at a time per cluster: a tab restored after a restart asks for discovery, a list and a watch
 * at once, and a second `open` would kill the worker the first is still using.
 */
export function connect(userId: string, id: string): Promise<KubeConnectResult> {
  const running = connecting.get(id);
  if (running) return running;
  const started = (async () => {
    const prepared = await prepareCluster(userId, id);
    if (!isExecTrusted(userId, id, prepared.exec)) return needsApproval(prepared.exec!);
    // Trusted now (or no plugin): what the linked file said may become the saved credentials.
    await persistRefreshed(userId, prepared);
    await kubeSessions.open(id, prepared.kubeconfig, { readOnly: prepared.fields.readOnly });
    let result: KubeConnectResult;
    try {
      result = await kubeSessions.request(id, 'connect');
    } catch (err) {
      // A worker that never answered must not stay registered as open.
      kubeSessions.abandon(id);
      throw err;
    }
    if (!result.ok) kubeSessions.abandon(id);
    else {
      maybeIndex(userId, id);
      // After a crash: the forwards the person had open come back, on the ports they had.
      void bestEffort(kubeSessions.restoreForwards(id), 'restore the open forwards', log);
    }
    if (result.ok && prepared.note) {
      result.steps.push({
        id: 'config',
        label: 'Kubeconfig file',
        state: 'warn',
        detail: prepared.note
      });
    }
    return result;
  })().finally(() => connecting.delete(id));
  connecting.set(id, started);
  return started;
}

/** How stale a cluster's search index may get before connecting reads it again. */
const INDEX_MAX_AGE_MS = 60 * 60 * 1000;
const indexing = new Map<string, Promise<{ count: number; indexedAt: number }>>();

/** Read the names of what the cluster holds into the search index. One read at a time per cluster. */
export function runIndex(
  userId: string,
  id: string
): Promise<{ count: number; indexedAt: number }> {
  const running = indexing.get(id);
  if (running) return running;
  const started = (async () => {
    await ensureOpen(userId, id);
    const entries = await kubeSessions.request(id, 'index');
    const indexedAt = Date.now();
    KubeIndexRepository.replace(userId, id, entries, indexedAt);
    return { count: entries.length, indexedAt };
  })().finally(() => indexing.delete(id));
  indexing.set(id, started);
  return started;
}

/** After a cluster connects: read it into the index if that was never done, or not lately. Never in the way. */
function maybeIndex(userId: string, id: string): void {
  const last = KubeIndexRepository.lastRun(userId, id);
  if (last !== null && Date.now() - last < INDEX_MAX_AGE_MS) return;
  runIndex(userId, id).catch(err => log.warn('could not index a cluster', err, { clusterId: id }));
}

/** The cluster's worker, started on demand: a tab restored after a restart must not need the user to reconnect. */
export async function ensureOpen(userId: string, id: string): Promise<void> {
  // An open worker answers whoever asks, so ownership is checked before it is consulted.
  requireClusterRow(userId, id);
  const running = connecting.get(id);
  if (!running && kubeSessions.has(id)) return;
  const result = await (running ?? connect(userId, id));
  if (result.ok) return;
  if (result.pendingExec) {
    throw new ClusterOpenError(
      'This cluster uses a credential plugin you have not approved on this device yet. Open its connection to review it.',
      'needs-user'
    );
  }
  const failed = result.steps.find(step => step.state === 'error');
  throw new ClusterOpenError(failed?.detail ?? 'Could not connect to this cluster.', 'unreachable');
}
