import type { KubeObject } from './types';

/**
 * Computes a human-readable age string from an ISO timestamp and current time in milliseconds.
 * Matches benPocket's `formatAge.ts` exactly.
 */
export function formatAge(timestamp: string | undefined | null, now: number): string {
  if (!timestamp) return '-';
  const created = new Date(timestamp).getTime();
  if (isNaN(created)) return '-';
  const diff = Math.max(0, now - created);
  const secs = Math.floor(diff / 1000);
  const mins = Math.floor(secs / 60);
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);

  if (days >= 365) {
    const years = Math.floor(days / 365);
    const remDays = days % 365;
    return remDays > 0 ? `${years}y${remDays}d` : `${years}y`;
  }
  if (days > 0) {
    const remHours = hours % 24;
    return remHours > 0 ? `${days}d${remHours}h` : `${days}d`;
  }
  if (hours > 0) {
    const remMins = mins % 60;
    return remMins > 0 ? `${hours}h${remMins}m` : `${hours}h`;
  }
  if (mins > 0) {
    const remSecs = secs % 60;
    return remSecs > 0 ? `${mins}m${remSecs}s` : `${mins}m`;
  }
  return `${Math.max(0, secs)}s`;
}

/**
 * Computes the pod status text following Kubernetes / kubectl / benPocket status rules:
 * - Terminating (if deletionTimestamp is present)
 * - Init:n/m, Init:CrashLoopBackOff, Init:Error, etc.
 * - Container waiting reason (CrashLoopBackOff, ImagePullBackOff, ErrImagePull, ContainerCreating, etc.)
 * - Container terminated with exitCode != 0 (OOMKilled, Error)
 * - Completed (phase === Succeeded or all containers completed exitCode 0)
 * - Status reason / phase (Running, Pending, Failed, etc.)
 */
export function computePodStatus(pod: KubeObject): string {
  const metadata = (pod.metadata as Record<string, unknown> | undefined) || {};
  const status = (pod.status as Record<string, unknown> | undefined) || {};

  // 1. Deletion takes precedence
  if (metadata.deletionTimestamp) {
    return 'Terminating';
  }

  // 2. Init containers
  const initStatuses = Array.isArray(status.initContainerStatuses)
    ? (status.initContainerStatuses as Array<Record<string, unknown>>)
    : [];
  const initTotal = initStatuses.length;

  for (let i = 0; i < initTotal; i++) {
    const init = initStatuses[i];
    const state = (init.state as Record<string, unknown> | undefined) || {};
    const terminated = state.terminated as Record<string, unknown> | undefined;
    const waiting = state.waiting as Record<string, unknown> | undefined;

    if (terminated) {
      if (typeof terminated.exitCode === 'number' && terminated.exitCode !== 0) {
        if (typeof terminated.reason === 'string' && terminated.reason) {
          return `Init:${terminated.reason}`;
        }
        return `Init:ExitCode:${terminated.exitCode}`;
      }
      // exitCode === 0: completed, continue checking next init container
      continue;
    }

    if (waiting) {
      const reason = typeof waiting.reason === 'string' ? waiting.reason : undefined;
      if (reason && reason !== 'PodInitializing') {
        return `Init:${reason}`;
      }
      return `Init:${i}/${initTotal}`;
    }

    if (state.running) {
      return `Init:${i}/${initTotal}`;
    }
  }

  // 3. Regular containers
  const containerStatuses = Array.isArray(status.containerStatuses)
    ? (status.containerStatuses as Array<Record<string, unknown>>)
    : [];

  // Check waiting containers first (CrashLoopBackOff, ImagePullBackOff, ErrImagePull, ContainerCreating, etc.)
  for (const c of containerStatuses) {
    const state = (c.state as Record<string, unknown> | undefined) || {};
    const waiting = state.waiting as Record<string, unknown> | undefined;
    if (waiting && typeof waiting.reason === 'string' && waiting.reason) {
      return waiting.reason;
    }
  }

  // Check terminated containers with non-zero exit code (OOMKilled, Error)
  for (const c of containerStatuses) {
    const state = (c.state as Record<string, unknown> | undefined) || {};
    const terminated = state.terminated as Record<string, unknown> | undefined;
    if (terminated && typeof terminated.exitCode === 'number' && terminated.exitCode !== 0) {
      return (typeof terminated.reason === 'string' && terminated.reason) || 'Error';
    }
  }

  const phase = typeof status.phase === 'string' ? status.phase : '';
  if (phase === 'Succeeded') {
    return 'Completed';
  }

  if (
    containerStatuses.length > 0 &&
    containerStatuses.every(c => {
      const state = (c.state as Record<string, unknown> | undefined) || {};
      const terminated = state.terminated as Record<string, unknown> | undefined;
      return terminated && terminated.exitCode === 0;
    })
  ) {
    return 'Completed';
  }

  if (typeof status.reason === 'string' && status.reason) {
    return status.reason;
  }
  if (phase) {
    return phase;
  }
  return 'Unknown';
}

/**
 * Computes ready/total container indicator as plain text (e.g. '1/1', '0/2').
 */
export function computeContainerReady(pod: KubeObject): string {
  const status = (pod.status as Record<string, unknown> | undefined) || {};
  const containerStatuses = Array.isArray(status.containerStatuses)
    ? (status.containerStatuses as Array<Record<string, unknown>>)
    : [];
  const readyCount = containerStatuses.filter(c => c && c.ready === true).length;
  const spec = (pod.spec as Record<string, unknown> | undefined) || {};
  const specContainers = Array.isArray(spec.containers) ? spec.containers : [];
  const totalCount =
    containerStatuses.length > 0 ? containerStatuses.length : specContainers.length;
  return `${readyCount}/${totalCount}`;
}

/**
 * Computes the total restarts across init containers and regular containers.
 */
export function computePodRestarts(pod: KubeObject): number {
  const status = (pod.status as Record<string, unknown> | undefined) || {};
  const initStatuses = Array.isArray(status.initContainerStatuses)
    ? (status.initContainerStatuses as Array<Record<string, unknown>>)
    : [];
  const containerStatuses = Array.isArray(status.containerStatuses)
    ? (status.containerStatuses as Array<Record<string, unknown>>)
    : [];
  return [...initStatuses, ...containerStatuses].reduce((acc, c) => {
    const count = typeof c?.restartCount === 'number' ? c.restartCount : 0;
    return acc + count;
  }, 0);
}

/**
 * Computes the controlling owner kind from metadata.ownerReferences.
 */
export function computeControlledBy(object: KubeObject): string | null {
  const metadata = (object.metadata as Record<string, unknown> | undefined) || {};
  const ownerRefs = Array.isArray(metadata.ownerReferences)
    ? (metadata.ownerReferences as Array<Record<string, unknown>>)
    : [];
  if (ownerRefs.length > 0 && typeof ownerRefs[0]?.kind === 'string' && ownerRefs[0].kind) {
    return ownerRefs[0].kind;
  }
  return null;
}

/**
 * Formats a label selector (e.g. spec.selector) as comma-separated `key=value` pairs.
 */
export function formatSelector(selector: unknown): string {
  if (!selector || typeof selector !== 'object') return '—';
  const sel = selector as Record<string, unknown>;
  const matchLabels =
    sel.matchLabels && typeof sel.matchLabels === 'object'
      ? (sel.matchLabels as Record<string, unknown>)
      : undefined;
  if (!matchLabels) return '—';
  const entries = Object.entries(matchLabels).map(([k, v]) => `${k}=${v}`);
  return entries.length > 0 ? entries.join(', ') : '—';
}

/**
 * Formats a volume's source as benPocket's PodVolumesSection does.
 */
export function formatVolumeSource(v: Record<string, unknown>): string {
  if (v.configMap && typeof v.configMap === 'object') {
    const cm = v.configMap as Record<string, unknown>;
    return `ConfigMap: ${cm.name ?? ''}`;
  }
  if (v.secret && typeof v.secret === 'object') {
    const sec = v.secret as Record<string, unknown>;
    return `Secret: ${sec.secretName ?? ''}`;
  }
  if (v.persistentVolumeClaim && typeof v.persistentVolumeClaim === 'object') {
    const pvc = v.persistentVolumeClaim as Record<string, unknown>;
    return `PVC: ${pvc.claimName ?? ''}`;
  }
  if (v.emptyDir) return 'emptyDir';
  if (v.hostPath && typeof v.hostPath === 'object') {
    const hp = v.hostPath as Record<string, unknown>;
    return `hostPath: ${hp.path ?? ''}`;
  }
  return '—';
}
