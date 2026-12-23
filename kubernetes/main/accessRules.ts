import type { KubeWriteAction } from '@ext/kubernetes/shared/types';
import { isValidNamespace, isValidObjectName } from '@ext/kubernetes/shared/kubeNames';
import { LABEL_SELECTOR_PATTERN } from '@ext/kubernetes/shared/kubeSelector';

export { LABEL_SELECTOR_PATTERN };

/** Characters a field selector may contain: alphanumeric and punctuation, at most 512 characters. */
export const FIELD_SELECTOR_PATTERN = /^[A-Za-z0-9_.:/=!,-]{1,512}$/;

/** Validate a label selector from IPC before sending it to the worker or cluster. */
export function checkLabelSelector(
  selector: string | undefined,
  options?: { required?: boolean }
): void {
  if (selector === undefined) {
    if (options?.required) throw new Error('That is not a selector.');
    return;
  }
  if (typeof selector !== 'string' || !LABEL_SELECTOR_PATTERN.test(selector)) {
    throw new Error('That is not a selector.');
  }
}

/** Validate a field selector from IPC before sending it to the worker or cluster. */
export function checkFieldSelector(selector: string | undefined): void {
  if (selector === undefined) return;
  if (typeof selector !== 'string' || !FIELD_SELECTOR_PATTERN.test(selector)) {
    throw new Error('That is not a field selector.');
  }
}

/**
 * The checks main makes before it asks the worker for a change, a log or a shell. One home, two callers: the IPC
 * handlers (`ipc/kube.handler.ts`, for the page) and the assistant's cluster access
 * (`ai/kubeAccess.ts`). The handler's behaviour and messages are the contract; do not reword here
 * without the handler tests.
 */

export const MAX_COMMAND_PARTS = 16;

const DNS = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;

/** What a log or shell request may ask for; it comes from the page, so it is checked here. */
export function checkStreamInput(
  pod: { namespace: string; name: string },
  container: string
): void {
  if (!DNS.test(pod.namespace) || !DNS.test(pod.name)) throw new Error('That is not a pod.');
  if (!/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(container ?? '')) {
    throw new Error('Choose a container.');
  }
}

/** A command to run in a container: a few parts, each a short string. */
export function checkExecCommand(command: unknown): asserts command is string[] {
  if (
    !Array.isArray(command) ||
    command.length === 0 ||
    command.length > MAX_COMMAND_PARTS ||
    command.some(part => typeof part !== 'string' || part.length > 4096)
  ) {
    throw new Error('That is not a command.');
  }
}

/** What a write may be, whatever the page sends. */
const WRITE_TYPES = new Set([
  'apply',
  'delete',
  'scale',
  'restart',
  'cordon',
  'drain',
  'secret-set',
  'secret-delete-key',
  'helm-rollback',
  'create',
  'patch'
]);

export function checkWrite(action: KubeWriteAction): void {
  if (!WRITE_TYPES.has(action?.type)) throw new Error('That is not a change this app makes.');
  if (action.type === 'helm-rollback') {
    if (!DNS.test(action.namespace ?? '') || !DNS.test(action.release ?? '')) {
      throw new Error('That is not a release.');
    }
    if (!Number.isInteger(action.revision) || action.revision < 1) {
      throw new Error('Choose a revision.');
    }
    if (typeof action.dryRun !== 'boolean')
      throw new Error('Choose whether to preview or roll back.');
    return;
  }
  if ('dryRun' in action && typeof action.dryRun !== 'boolean') {
    throw new Error('Choose whether to preview or make the change.');
  }
  if (action.type === 'create') {
    if (typeof action.yaml !== 'string' || action.yaml.length > 2_000_000) {
      throw new Error('There is nothing to create.');
    }
    if (action.namespace && !DNS.test(action.namespace))
      throw new Error('That is not a namespace.');
    return;
  }
  const ref = action.ref;
  if (
    !ref ||
    typeof ref.name !== 'string' ||
    !isValidObjectName(ref.name) ||
    // A cluster-wide object has no namespace: absent or empty.
    (ref.namespace && !isValidNamespace(ref.namespace)) ||
    typeof ref.resource !== 'string' ||
    typeof ref.version !== 'string' ||
    typeof ref.group !== 'string'
  ) {
    throw new Error('That is not an object.');
  }
  if (
    action.type === 'patch' &&
    (!action.patch || typeof action.patch !== 'object' || Array.isArray(action.patch))
  ) {
    throw new Error('That is not a patch.');
  }
  if (
    action.type === 'secret-set' &&
    (typeof action.key !== 'string' ||
      !action.key ||
      typeof action.value !== 'string' ||
      action.value.length > 1_048_576)
  ) {
    throw new Error('That is not a Secret key or value.');
  }
  if (action.type === 'secret-delete-key' && (typeof action.key !== 'string' || !action.key)) {
    throw new Error('Choose a key to remove.');
  }
  if (action.type === 'cordon' && typeof action.unschedulable !== 'boolean') {
    throw new Error('Choose whether to cordon or uncordon.');
  }
  if (
    action.type === 'drain' &&
    action.waitSeconds !== undefined &&
    (!Number.isFinite(action.waitSeconds) || action.waitSeconds < 0 || action.waitSeconds > 600)
  ) {
    throw new Error('Wait between 0 and 600 seconds.');
  }
  if (action.type === 'scale' && !Number.isInteger(action.replicas)) {
    throw new Error('That is not a number of replicas.');
  }
  if (
    action.type === 'apply' &&
    (typeof action.yaml !== 'string' || typeof action.original !== 'string')
  ) {
    throw new Error('There is nothing to apply.');
  }
}

/** Asking what a change would do, which changes nothing and so needs no typed name on a production cluster. */
export function isDryRunWrite(action: KubeWriteAction): boolean {
  return (
    (action.type === 'apply' || action.type === 'create' || action.type === 'helm-rollback') &&
    action.dryRun === true
  );
}

/**
 * The typed name a change needs on any cluster: a Secret's key is changed with the Secret's name typed, a rollback
 * with the release's. A preview of a rollback is free. Returns the message to show, or nothing.
 */
export function nameConfirmationProblem(
  action: KubeWriteAction,
  confirmName: string | undefined
): string | undefined {
  if (
    (action.type === 'secret-set' || action.type === 'secret-delete-key') &&
    confirmName?.trim() !== action.ref.name
  ) {
    return "Type the Secret's name to confirm the change.";
  }
  if (action.type === 'helm-rollback' && !action.dryRun && confirmName?.trim() !== action.release) {
    return "Type the release's name to confirm the rollback.";
  }
  return undefined;
}

/** What a production cluster asks to be typed for: the cluster's name, so it cannot be done by a stray Enter. */
export type ProductionAction =
  'confirm the change' | 'open a shell' | 'run a command' | 'run kubectl';

export function productionConfirmProblem(
  what: ProductionAction,
  input: { environment?: string; confirm?: string; clusterName: string }
): string | undefined {
  if (input.environment === 'production' && input.confirm?.trim() !== input.clusterName.trim()) {
    return `This is a production cluster. Type its name to ${what}.`;
  }
  return undefined;
}
