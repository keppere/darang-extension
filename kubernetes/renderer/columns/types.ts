import type { KubeCell, KubeObjectRef } from '@ext/kubernetes/shared/types';

/** A Kubernetes object as the API returns it. A Secret's `data` and `stringData` are removed before it reaches the renderer. */
export type KubeObject = Record<string, unknown>;

/** An object a cell points at: what a click on the cell opens. `apiVersion` (`apps/v1`) is for kinds not in the core group. */
export interface KubeLinkTarget {
  kind: string;
  name: string;
  namespace?: string;
  apiVersion?: string;
  /** The exact object, when the list already knows it (the row's own): opened as it is, without looking the kind up. */
  ref?: KubeObjectRef;
}

export interface ColumnContext {
  /** Milliseconds since the epoch: the clock an Age is read against, so a column stays a pure function. */
  now: number;
  /** Display timezone for formatting instant cells. */
  zone?: string;
}

/**
 * One column of a kind's list, in the order benPocket prints it (`../benpocket/src/renderer/tools/kuberneter/components/workspace/<kind>/<Kind>Table.tsx`).
 * Every column is shown; none is hidden by default.
 */
export interface KubeColumnSpec {
  /** The header text exactly as benPocket prints it. */
  header: string;
  /**
   * How the cell is drawn and sorted.
   * - `text` (default): the value as text.
   * - `number`: sorted numerically.
   * - `age`: `value` returns the ISO timestamp (`metadata.creationTimestamp`); the grid shows the time since, counting every second.
   * - `status`: text drawn in the colour of what it says (`kubeStatusTone`): Running green, Pending yellow, Failed red.
   * - `cpu` / `memory`: filled by the metrics join (`value` returns null); only Pods and Nodes use them.
   */
  type?: 'text' | 'number' | 'age' | 'status' | 'cpu' | 'memory';
  /** The cell for this object. Pure: no store reads, no clock except `ctx.now`. `null` shows as empty. */
  value: (object: KubeObject, ctx: ColumnContext) => KubeCell;
  /**
   * The object the cell points at, when it does: the cell is drawn as a link and a click opens that object in a tab (not the
   * whole row). `null` leaves this row's cell as text. A column headed Namespace needs none: it links to the Namespace.
   */
  link?: (object: KubeObject, ctx: ColumnContext) => KubeLinkTarget | null;
}

/** The columns of one kind: `group` is the API group (`''` for core), `resource` the plural (`pods`). */
export interface KubeKindColumns {
  group: string;
  resource: string;
  columns: KubeColumnSpec[];
}
