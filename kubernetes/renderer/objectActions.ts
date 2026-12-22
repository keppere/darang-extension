import {
  Ban,
  Cable,
  CircleCheck,
  Droplets,
  Pencil,
  RefreshCw,
  RotateCw,
  Scaling,
  ScrollText,
  SquareTerminal,
  Trash2,
  type LucideIcon
} from 'lucide-react';
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';
import { canRestart, canScale, isNodeRef, isSecretRef } from './changeObject';
import { isPodRef } from './openKubeObject';

/**
 * The actions of an object page, in the one order they have on every page. A slot that does not apply to a kind is left out
 * (never a disabled placeholder), so the order never differs between pages, only which slots exist.
 * Contract of package H.
 */
export const OBJECT_ACTION_ORDER = [
  'logs',
  'shell',
  'port-forward',
  'scale',
  'restart',
  'rollback',
  'cordon',
  'drain',
  'edit',
  'delete',
  'refresh'
] as const;

export type ObjectActionId = (typeof OBJECT_ACTION_ORDER)[number];

export interface ObjectActionDescriptor {
  id: ObjectActionId;
  label: string;
  icon: LucideIcon;
  disabled: boolean;
  reason?: string;
  loading: boolean;
}

const isServiceRef = (ref: Pick<KubeObjectRef, 'group' | 'resource'>) =>
  ref.group === '' && ref.resource === 'services';

const isCordoned = (obj: unknown): boolean => {
  if (!obj || typeof obj !== 'object') return false;
  const spec = (obj as { spec?: { unschedulable?: boolean } }).spec;
  return spec?.unschedulable === true;
};

/**
 * Pure descriptor builder for the actions of an object page.
 * Returns the slots that apply in strictly `OBJECT_ACTION_ORDER`.
 */
export function availableActions(
  ref?: KubeObjectRef | null,
  object?: unknown,
  cluster?: { readOnly?: boolean } | null,
  options?: { loading?: Partial<Record<ObjectActionId, boolean>> }
): ObjectActionDescriptor[] {
  if (!ref) return [];

  const isReadOnly = !!cluster?.readOnly;
  const cordoned = isCordoned(object);
  const secret = isSecretRef(ref) || (ref.group === '' && ref.kind === 'Secret');
  const pod = isPodRef(ref) || (ref.group === '' && ref.kind === 'Pod');
  const service = isServiceRef(ref) || (ref.group === '' && ref.kind === 'Service');
  const node = isNodeRef(ref) || (ref.group === '' && ref.kind === 'Node');
  const phase = (object as { status?: { phase?: unknown } } | null | undefined)?.status?.phase;
  const podFinished = pod && (phase === 'Succeeded' || phase === 'Failed');

  const actions: ObjectActionDescriptor[] = [];

  for (const id of OBJECT_ACTION_ORDER) {
    const loading = !!options?.loading?.[id];
    switch (id) {
      case 'logs':
        if (pod) {
          actions.push({
            id,
            label: 'Logs',
            icon: ScrollText,
            disabled: false,
            loading
          });
        }
        break;
      case 'shell':
        if (pod) {
          actions.push({
            id,
            label: 'Shell',
            icon: SquareTerminal,
            disabled: isReadOnly || podFinished,
            reason: isReadOnly
              ? 'This cluster is read-only'
              : podFinished
                ? 'This pod has finished: there is no container to open a shell in'
                : undefined,
            loading
          });
        }
        break;
      case 'port-forward':
        if (pod || service) {
          actions.push({
            id,
            label: 'Port-forward',
            icon: Cable,
            disabled: false,
            loading
          });
        }
        break;
      case 'scale':
        if (canScale(ref)) {
          actions.push({
            id,
            label: 'Scale',
            icon: Scaling,
            disabled: isReadOnly,
            reason: isReadOnly ? 'This cluster is read-only' : undefined,
            loading
          });
        }
        break;
      case 'restart':
        if (canRestart(ref)) {
          actions.push({
            id,
            label: 'Restart',
            icon: RotateCw,
            disabled: isReadOnly,
            reason: isReadOnly ? 'This cluster is read-only' : undefined,
            loading
          });
        }
        break;
      case 'rollback':
        // A Deployment rollback needs a new write action and this task adds none.
        // Left out per design decision 3 and task brief.
        break;
      case 'cordon':
        if (node) {
          actions.push({
            id,
            label: cordoned ? 'Uncordon' : 'Cordon',
            icon: cordoned ? CircleCheck : Ban,
            disabled: isReadOnly,
            reason: isReadOnly ? 'This cluster is read-only' : undefined,
            loading
          });
        }
        break;
      case 'drain':
        if (node) {
          actions.push({
            id,
            label: 'Drain',
            icon: Droplets,
            disabled: isReadOnly,
            reason: isReadOnly ? 'This cluster is read-only' : undefined,
            loading
          });
        }
        break;
      case 'edit':
        actions.push({
          id,
          label: 'Edit YAML',
          icon: Pencil,
          disabled: isReadOnly || secret,
          reason: isReadOnly
            ? 'This cluster is read-only'
            : secret
              ? "A Secret's values are never shown, so it cannot be edited here"
              : undefined,
          loading
        });
        break;
      case 'delete':
        actions.push({
          id,
          label: 'Delete',
          icon: Trash2,
          disabled: isReadOnly,
          reason: isReadOnly ? 'This cluster is read-only' : undefined,
          loading
        });
        break;
      case 'refresh':
        actions.push({
          id,
          label: 'Refresh',
          icon: RefreshCw,
          disabled: false,
          loading
        });
        break;
    }
  }

  return actions;
}
