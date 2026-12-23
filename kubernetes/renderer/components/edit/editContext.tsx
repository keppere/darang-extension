import { createContext, useContext } from 'react';
import type { DraftControl } from '@ext/kubernetes/renderer/editing';
import type { EditPath } from '@ext/kubernetes/renderer/overview/types';

/**
 * What an editable control of the Overview talks to. `KubeObjectTab` owns the draft and provides this; the controls
 * (`EditableValue`, `EditableMap`, `EditableTable`) only read and write through it, so they never see the tab, the
 * store or the cluster.
 */
export interface OverviewEditController {
  /** Editing is allowed on this page: not read-only, not busy, not a kind that is never edited here. */
  enabled: boolean;
  /** Why it is not (shown as a tooltip on a value that would otherwise open for editing). */
  disabledReason?: string;
  /** The value at a path as the page should show it: the draft's value when the path was edited, else the live object's. */
  valueAt(path: EditPath): unknown;
  /** The live object's value at a path, whatever the draft says (a control starts from it and reverts to it). */
  liveAt(path: EditPath): unknown;
  /** The path has an unsaved edit. */
  isDirty(path: EditPath): boolean;
  /** The cluster changed this path after the edit began. */
  isConflict(path: EditPath): boolean;
  /** Put one edit into the draft. `value` is the typed value, or `REMOVE` (from `renderer/editing.ts`) to delete the field. */
  set(edit: { path: EditPath; control: DraftControl }, value: unknown): void;
  /** Take one edit back out of the draft. */
  revert(path: EditPath): void;
}

export const OverviewEditContext = createContext<OverviewEditController | null>(null);

/** The controller of the page this control is on, or `null` outside an object page (the cluster Overview, a test). */
export function useOverviewEdit(): OverviewEditController | null {
  return useContext(OverviewEditContext);
}
