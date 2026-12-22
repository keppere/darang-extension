import { kubeApi } from './kube.api';
import { hostDialogs } from '@host/renderer/dialogs';
import { useKubeStore } from './kube.store';
import { useKubeTreeStore } from './kubeTree.store';
import type { KubeObjectRef, KubeWriteAction, KubeWriteResult } from '@ext/kubernetes/shared/types';
import { KUBE_RESTARTABLE, KUBE_SCALABLE, kubeKindKey } from '@ext/kubernetes/shared/kubeResources';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('kube');

const clusterOf = (clusterId: string) =>
  useKubeStore.getState().clusters.find(c => c.id === clusterId);

/** Whether the cluster refuses changes (its own switch; the worker enforces it too). */
export const isReadOnlyCluster = (clusterId: string): boolean => !!clusterOf(clusterId)?.readOnly;

export const canScale = (ref: Pick<KubeObjectRef, 'group' | 'resource'>) =>
  KUBE_SCALABLE.has(kubeKindKey(ref));
export const canRestart = (ref: Pick<KubeObjectRef, 'group' | 'resource'>) =>
  KUBE_RESTARTABLE.has(kubeKindKey(ref));
export const isNodeRef = (ref: Pick<KubeObjectRef, 'group' | 'resource'>) =>
  ref.group === '' && ref.resource === 'nodes';
export const isSecretRef = (ref: Pick<KubeObjectRef, 'group' | 'resource'>) =>
  ref.group === '' && ref.resource === 'secrets';

/**
 * Ask the user before a change. A production cluster makes them type its name (and the answer travels with the
 * change, where main checks it again); any other cluster asks once. Returns what to send as `confirm`, or null
 * when the user backed out.
 */
export async function confirmChange(
  clusterId: string,
  options: { title: string; message: string; confirmText: string; danger?: boolean }
): Promise<{ confirm?: string } | null> {
  const cluster = clusterOf(clusterId);
  const dialogs = hostDialogs;
  // A read-only cluster refuses every change, so the person is not asked to confirm one.
  if (cluster?.readOnly) {
    await dialogs.alert({
      title: 'This cluster is read-only',
      message: 'Turn read-only off in its connection settings to change it.'
    });
    return null;
  }
  if (cluster?.environment === 'production') {
    const typed = await dialogs.prompt({
      title: options.title,
      message: `${options.message}\n\nThis is a production cluster. Type its name, ${cluster.name}, to confirm.`,
      promptPlaceholder: cluster.name,
      confirmText: options.confirmText,
      isDangerous: options.danger ?? false,
      validator: value => ({
        isValid: value.trim() === cluster.name,
        message: value ? 'That is not the cluster’s name.' : undefined
      })
    });
    return typed === null ? null : { confirm: typed };
  }
  const ok = await dialogs.confirm({
    title: options.title,
    message: options.message,
    confirmText: options.confirmText,
    isDangerous: options.danger ?? false
  });
  return ok ? {} : null;
}

/** Send a change. A refusal or failure is shown to the user and returns null. */
export async function sendChange(
  clusterId: string,
  action: KubeWriteAction,
  confirm?: string,
  extra: { confirmName?: string; progressId?: string } = {}
): Promise<KubeWriteResult | null> {
  try {
    const result = await kubeApi.write({
      id: clusterId,
      action,
      ...(confirm ? { confirm } : {}),
      ...(extra.confirmName ? { confirmName: extra.confirmName } : {}),
      ...(extra.progressId ? { progressId: extra.progressId } : {})
    });
    // What the tree listed before the change (a deleted object, a new one) is out of date; a dry run changed nothing.
    if (!('dryRun' in action && action.dryRun)) {
      useKubeTreeStore.getState().reloadLoaded(clusterId);
    }
    return result;
  } catch (err) {
    await hostDialogs.alert({
      title: 'The cluster did not accept that',
      message: errorMessage(err)
    });
    return null;
  }
}

const label = (ref: KubeObjectRef) => `${ref.kind ?? ref.resource} ${ref.name}`;

export async function deleteObject(clusterId: string, ref: KubeObjectRef): Promise<boolean> {
  const asked = await confirmChange(clusterId, {
    title: `Delete ${label(ref)}?`,
    message: `${ref.namespace ? `It is in ${ref.namespace}. ` : ''}Whatever it owns goes with it, and this cannot be undone.`,
    confirmText: 'Delete',
    danger: true
  });
  if (!asked) return false;
  return !!(await sendChange(clusterId, { type: 'delete', ref }, asked.confirm));
}

export async function scaleObject(
  clusterId: string,
  ref: KubeObjectRef,
  current?: number
): Promise<boolean> {
  const typed = await hostDialogs.prompt({
    title: `Scale ${label(ref)}`,
    message: 'How many replicas?',
    promptDefaultValue: current === undefined ? '1' : String(current),
    confirmText: 'Scale',
    validator: value => ({
      isValid: /^\d{1,5}$/.test(value.trim()) && Number(value) <= 10_000,
      message: 'A whole number from 0 to 10,000.'
    })
  });
  if (typed === null) return false;
  const replicas = Number(typed.trim());
  const asked = await confirmChange(clusterId, {
    title: `Scale ${label(ref)} to ${replicas}?`,
    message: replicas === 0 ? 'It will have no pods running.' : `It will run ${replicas} replicas.`,
    confirmText: 'Scale',
    danger: replicas === 0
  });
  if (!asked) return false;
  return !!(await sendChange(clusterId, { type: 'scale', ref, replicas }, asked.confirm));
}

export async function restartObject(clusterId: string, ref: KubeObjectRef): Promise<boolean> {
  const asked = await confirmChange(clusterId, {
    title: `Restart ${label(ref)}?`,
    message: 'Its pods are replaced one after another, as a rollout.',
    confirmText: 'Restart'
  });
  if (!asked) return false;
  return !!(await sendChange(clusterId, { type: 'restart', ref }, asked.confirm));
}

export async function cordonNode(
  clusterId: string,
  ref: KubeObjectRef,
  unschedulable: boolean
): Promise<boolean> {
  const asked = await confirmChange(clusterId, {
    title: `${unschedulable ? 'Cordon' : 'Uncordon'} ${ref.name}?`,
    message: unschedulable
      ? 'No new pods will be placed on it. The ones running there keep running.'
      : 'Pods can be placed on it again.',
    confirmText: unschedulable ? 'Cordon' : 'Uncordon'
  });
  if (!asked) return false;
  return !!(await sendChange(clusterId, { type: 'cordon', ref, unschedulable }, asked.confirm));
}

/** How long a drain waits for pods to stop, as `kubectl drain --timeout` would. */
const DRAIN_WAIT_SECONDS = 120;

/**
 * Drain a node: cordon it, ask its pods to leave, and wait for them to stop (retrying the ones a disruption budget
 * holds back). Progress arrives line by line on `hooks.onLine`; `hooks.onStart` hands over a function that stops the
 * waiting (the pods already asked still leave). Without hooks the result is shown in a dialog.
 */
export async function drainNode(
  clusterId: string,
  ref: KubeObjectRef,
  hooks?: { onLine: (line: string) => void; onStart?: (stop: () => void) => void }
): Promise<boolean> {
  const asked = await confirmChange(clusterId, {
    title: `Drain ${ref.name}?`,
    message: `The node is cordoned, then its pods are evicted so they start elsewhere, and this waits up to ${DRAIN_WAIT_SECONDS} seconds for them to stop. DaemonSet and static pods stay. A pod a disruption budget protects is asked again until the time is up, then reported, never forced.`,
    confirmText: 'Drain',
    danger: true
  });
  if (!asked) return false;

  // The window listens on an id of its own before asking, so no line of the progress can be missed.
  const progressId = crypto.randomUUID();
  const off = hooks
    ? kubeApi.onStreamEvent(event => {
        if (event.id === clusterId && event.streamId === progressId && event.kind === 'data') {
          for (const line of event.data.split('\n')) if (line) hooks.onLine(line);
        }
      })
    : undefined;
  hooks?.onStart?.(
    () => void bestEffort(kubeApi.streamStop(clusterId, progressId), 'stop drain stream', log)
  );
  try {
    const result = await sendChange(
      clusterId,
      { type: 'drain', ref, waitSeconds: DRAIN_WAIT_SECONDS },
      asked.confirm,
      { progressId }
    );
    if (!result) return false;
    if (!hooks) {
      await hostDialogs.alert({
        title: 'Drain',
        message: [result.summary, ...(result.details ?? [])].join('\n')
      });
    }
    return true;
  } finally {
    off?.();
  }
}

/**
 * Set one key of a Secret to a new value. The Secret's name is typed even on a cluster that is not production, and
 * the key is the only thing sent: no call ever carries all of a Secret's values.
 */
export async function setSecretKey(
  clusterId: string,
  ref: KubeObjectRef,
  key: string,
  value: string
): Promise<boolean> {
  const asked = await confirmChange(clusterId, {
    title: `Change ${key} in ${ref.name}?`,
    message: 'The new value replaces the old one in the cluster.',
    confirmText: 'Continue',
    danger: true
  });
  if (!asked) return false;
  const typed = await typeName(ref.name, `Type the Secret's name, ${ref.name}, to change ${key}.`);
  if (typed === null) return false;
  return !!(await sendChange(clusterId, { type: 'secret-set', ref, key, value }, asked.confirm, {
    confirmName: typed
  }));
}

export async function deleteSecretKey(
  clusterId: string,
  ref: KubeObjectRef,
  key: string
): Promise<boolean> {
  const asked = await confirmChange(clusterId, {
    title: `Remove ${key} from ${ref.name}?`,
    message: 'The key and its value are removed from the Secret.',
    confirmText: 'Continue',
    danger: true
  });
  if (!asked) return false;
  const typed = await typeName(ref.name, `Type the Secret's name, ${ref.name}, to remove ${key}.`);
  if (typed === null) return false;
  return !!(await sendChange(clusterId, { type: 'secret-delete-key', ref, key }, asked.confirm, {
    confirmName: typed
  }));
}

/** Ask for a name to be typed: the confirmation for the changes that matter most. */
export function typeName(expected: string, message: string): Promise<string | null> {
  return hostDialogs.prompt({
    title: 'Confirm',
    message,
    promptPlaceholder: expected,
    confirmText: 'Confirm',
    isDangerous: true,
    validator: value => ({
      isValid: value.trim() === expected,
      message: value ? 'That is not the name.' : undefined
    })
  });
}

/**
 * Roll a Helm release back to an earlier revision. The server is asked first what that would do (a dry run of
 * everything), the person sees the list of objects to apply, delete and keep, and then types the release's name.
 */
export async function rollbackRelease(
  clusterId: string,
  namespace: string,
  release: string,
  revision: number
): Promise<boolean> {
  const preview = await sendChange(clusterId, {
    type: 'helm-rollback',
    namespace,
    release,
    revision,
    dryRun: true
  });
  if (!preview) return false;
  const asked = await confirmChange(clusterId, {
    title: `Roll ${release} back to revision ${revision}?`,
    message: [
      preview.summary,
      ...(preview.details ?? []).map(d => `• ${d}`),
      '',
      'Hooks are not run from here, and the change is recorded as a new revision.'
    ].join('\n'),
    confirmText: 'Continue',
    danger: true
  });
  if (!asked) return false;
  const typed = await typeName(release, `Type the release's name, ${release}, to roll it back.`);
  if (typed === null) return false;
  return !!(await sendChange(
    clusterId,
    { type: 'helm-rollback', namespace, release, revision, dryRun: false },
    asked.confirm,
    { confirmName: typed }
  ));
}
