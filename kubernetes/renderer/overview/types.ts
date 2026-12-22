import type { KubeLinkTarget, KubeObject } from '../columns/types';

/** One line of an overview: a label and its value, as benPocket's detail page prints it. */
export interface OverviewRow {
  label: string;
  value: string;
  /** Drawn in the monospace face: names, images, addresses. */
  mono?: boolean;
  tone?: 'ok' | 'warn' | 'error' | 'neutral';
  /** The value names another object; the tab draws it as a link that opens that object. */
  link?: { kind: string; name: string; namespace?: string };
  /** Tooltip text, e.g. original RFC 3339 text and resolved timezone. */
  title?: string;
  /** The property can be changed here (double click): where it lives in the manifest and which control edits it. */
  edit?: OverviewEdit;
}

/** A step down the manifest: a key, a list index, or the list item whose `key` field equals `value` (a container by name). */
export type EditPath = Array<string | number | { key: string; value: string | number }>;

export type EditControl =
  | { type: 'string'; multiline?: boolean; placeholder?: string }
  | { type: 'int'; min?: number; max?: number }
  | { type: 'bool' }
  | { type: 'enum'; options: string[] }
  /** `100m`, `128Mi`, `5Gi`: validated, never converted. */
  | { type: 'quantity' }
  /** A whole number of seconds, shown with an `s`. */
  | { type: 'duration' }
  /** `1` or `"25%"`. */
  | { type: 'intOrPercent' }
  /** A port number or a port name (`8080` or `http`): digits become a number, anything else stays text. */
  | { type: 'intOrString' }
  /** Command, args, hosts: one item per line in the editor. */
  | { type: 'stringList' };

/**
 * How one value of an overview can be edited. The value an input starts from is read from the object at `path`, never parsed from the
 * row's display text.
 */
export interface OverviewEdit {
  path: EditPath;
  control: EditControl;
  /** An empty input removes the field (an optional field). */
  clearable?: boolean;
  /** The property is absent today: the row shows a muted dash and can still be set. */
  unset?: boolean;
  /** Why it cannot be changed here (immutable after creation); the row stays read-only with this as its tooltip. */
  lockedReason?: string;
}

/** A block of key/value pairs edited as a whole (labels, annotations, nodeSelector, ConfigMap data). */
export interface OverviewMapEdit {
  path: EditPath;
  label: string;
}

/** A table whose cells, and optionally its lines, can be edited. Each line is the list item at `path` with the `key` field's value. */
export interface OverviewTableEdit {
  path: EditPath;
  /**
   * The field that names a list item (`name` for containers and env vars); lines are then addressed by it, so a reorder in the cluster
   * does not move an edit. Absent for unnamed items (ports, tolerations, RBAC rules): lines are addressed by position.
   */
  key?: string;
  /** One entry per column, by position; a column without one is read-only. */
  columns: Array<{ field: EditPath; control: EditControl } | undefined>;
  addable?: boolean;
  removable?: boolean;
  /** A line whose item has any of these keys cannot be edited or removed (an env var with `valueFrom`). */
  lockedWhenItemHas?: string[];
  /** The item a new line starts as (the key is filled in by the user). */
  newItem?: Record<string, unknown>;
}

/** A block of the Overview tab. The first section of a kind is its properties; later ones follow benPocket's detail page top to bottom. */
export interface OverviewSection {
  /** Absent for the properties block, which has no heading. */
  title?: string;
  rows: OverviewRow[];
  /** A section that is a table (Containers, Ports, Rules…): drawn as an embedded grid (`KubeGrid`). */
  table?: OverviewTable;
  /**
   * Sections with the same `group` that follow each other are drawn as one card with that title (a container's image, ports, env and
   * probes are one card per container). The sections keep their own `title` inside the card.
   */
  group?: string;
  /** The card starts closed (a long list nobody needs at first: environment variables, annotations). */
  collapsed?: boolean;
  /**
   * The section is a key/value block that can be edited as a whole.
   * A section with `mapEdit` is the key/value block itself and has a title; while editing is on, the editable grid replaces
   * its rows AND its table; a table (or rows) on it is the read-only view for when editing is off. The first section of a
   * kind never has `mapEdit`.
   */
  mapEdit?: OverviewMapEdit;
  /** What a section with nothing to list says while editing is off (a NetworkPolicy whose empty selector selects every pod). */
  emptyText?: string;
}

/** The cell kinds of a table column: the same ones a list's columns have. */
export type OverviewColumnKind = 'text' | 'number' | 'link' | 'status' | 'age';

/** A table of a section. Cells are text; a `link` column's targets and an `age` column's timestamps ride in the same cells and `links`. */
export interface OverviewTable {
  headers: string[];
  /** One array of cells per line, in the order of `headers`. An `age` cell holds the ISO timestamp (the grid counts it). */
  lines: string[][];
  /** The kind of each column, by position; missing means `text`. */
  kinds?: OverviewColumnKind[];
  /** For each line, the object a `link` cell opens, by the column's position; `undefined` or a missing entry leaves the cell as text. */
  links?: Array<Array<KubeLinkTarget | undefined>>;
  edit?: OverviewTableEdit;
  /**
   * Edits of single cells, by line and then by column (like `lines`): the Value column of a custom resource's key/value table, whose
   * lines are not list items. A missing line or column is read-only. A line carries its own path, so it is not shifted by a reorder.
   */
  cellEdits?: Array<Array<OverviewEdit | undefined>>;
}

export interface OverviewContext {
  now: number;
  /** Display timezone for formatting instant values. */
  zone?: string;
}

/** The overview of one kind in benPocket's order. `group` is the API group (`''` for core), `kind` the Kind (`Pod`). */
export interface KindOverview {
  group: string;
  kind: string;
  /** Pure: reads the object it is given. Sections that benPocket draws from other objects (events, related pods) are not here. */
  summarize: (object: KubeObject, ctx: OverviewContext) => OverviewSection[];
}
