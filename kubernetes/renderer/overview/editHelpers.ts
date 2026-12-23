import type { EditControl, EditPath, OverviewEdit, OverviewRow, OverviewTableEdit } from './types';

/**
 * Small constructors for the `edit` descriptors of overview rows, so a kind's spec says what a value is
 * (`int(['spec', 'replicas'])`) and not how a control is shaped. Pure; no object is read here.
 */

type Opts = Pick<OverviewEdit, 'clearable' | 'unset' | 'lockedReason'>;

const make = (path: EditPath, control: EditControl, opts: Opts = {}): OverviewEdit => ({
  path,
  control,
  // Only the descriptor's own flags: the control's options (min, max, multiline) are already in `control`.
  ...(opts.clearable ? { clearable: true } : {}),
  ...(opts.unset ? { unset: true } : {}),
  ...(opts.lockedReason ? { lockedReason: opts.lockedReason } : {})
});

export const editString = (path: EditPath, opts?: Opts & { multiline?: boolean }): OverviewEdit =>
  make(path, { type: 'string', ...(opts?.multiline ? { multiline: true } : {}) }, opts);
export const editInt = (
  path: EditPath,
  opts?: Opts & { min?: number; max?: number }
): OverviewEdit =>
  make(
    path,
    {
      type: 'int',
      ...(opts?.min !== undefined ? { min: opts.min } : {}),
      ...(opts?.max !== undefined ? { max: opts.max } : {})
    },
    opts
  );
export const editBool = (path: EditPath, opts?: Opts): OverviewEdit =>
  make(path, { type: 'bool' }, opts);
export const editEnum = (path: EditPath, options: string[], opts?: Opts): OverviewEdit =>
  make(path, { type: 'enum', options }, opts);
export const editQuantity = (path: EditPath, opts?: Opts): OverviewEdit =>
  make(path, { type: 'quantity' }, opts);
export const editDuration = (path: EditPath, opts?: Opts): OverviewEdit =>
  make(path, { type: 'duration' }, opts);
export const editIntOrPercent = (path: EditPath, opts?: Opts): OverviewEdit =>
  make(path, { type: 'intOrPercent' }, opts);
export const editStringList = (path: EditPath, opts?: Opts): OverviewEdit =>
  make(path, { type: 'stringList' }, opts);

/** A property that cannot be changed on an existing object: the row stays read-only and says why. */
export const editLocked = (path: EditPath, control: EditControl, reason: string): OverviewEdit =>
  make(path, control, { lockedReason: reason });

/** An optional property that is not set today: a muted dash that can still be set by a double click. */
export function unsetRow(label: string, edit: OverviewEdit, mono?: boolean): OverviewRow {
  return { label, value: '—', ...(mono ? { mono } : {}), edit: { ...edit, unset: true } };
}

/** The list item whose `key` field equals `value`, as a path step (a container by name). */
export const byKey = (
  key: string,
  value: string | number
): { key: string; value: string | number } => ({
  key,
  value
});

/** A table edit with its columns given in header order (`undefined`: that column is read-only). */
export function tableEdit(edit: OverviewTableEdit): OverviewTableEdit {
  return edit;
}

/** The pod template of a workload kind, as a path prefix: Deployment, StatefulSet, DaemonSet, ReplicaSet, Job. */
export const TEMPLATE_SPEC: EditPath = ['spec', 'template', 'spec'];
/** The pod template of a CronJob. */
export const CRONJOB_TEMPLATE_SPEC: EditPath = ['spec', 'jobTemplate', 'spec', 'template', 'spec'];

/**
 * The value at a path of a plain JSON object; a `{ key, value }` step finds the list item whose `key` field equals `value`.
 * `undefined` when any step is missing. The tests of every kind's spec use it to prove a descriptor points at a real field.
 */
export function valueAtPath(doc: unknown, path: EditPath): unknown {
  let node: unknown = doc;
  for (const step of path) {
    if (node === null || node === undefined) return undefined;
    if (typeof step === 'string') {
      if (typeof node !== 'object' || Array.isArray(node)) return undefined;
      node = (node as Record<string, unknown>)[step];
    } else if (typeof step === 'number') {
      node = Array.isArray(node) ? node[step] : undefined;
    } else {
      node = Array.isArray(node)
        ? node.find(item => {
            if (item === null || typeof item !== 'object') return false;
            const found = (item as Record<string, unknown>)[step.key];
            return found !== undefined && String(found) === String(step.value);
          })
        : undefined;
    }
  }
  return node;
}
