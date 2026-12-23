import type { DialectId } from '@shared/types/connection.types';

/**
 * A value a dialect default can hold. Toggles are booleans, numbers are
 * numbers, selects and text are strings; nothing else reaches a draft.
 */
export type DefaultValue = string | number | boolean;

export type DefaultControl =
  | { kind: 'number'; min: number; max: number; unit?: string }
  | { kind: 'text'; maxLength: number }
  | { kind: 'toggle' }
  | { kind: 'select'; options: readonly { value: string; label: string }[] };

/**
 * Where a default lands when a new connection of that dialect is started.
 *
 * - `draft`: a field of the connection dialog's draft, at `path`
 *   (`pgOptions.statementTimeoutSec`).
 * - `identity`: the dialog header's identity (`environment`).
 * - `tab`: not a connection field at all; read when a query tab opens
 *   (the search engine's query language).
 */
export type DefaultTarget = 'draft' | 'identity' | 'tab';

export interface ConnectionDefaultField {
  /** Stable id, the key the value is stored under. Unique within a dialect. */
  id: string;
  label: string;
  description?: string;
  target: DefaultTarget;
  /** Dot path into the draft for `draft`; the identity key for `identity`; the tab key for `tab`. */
  path: string;
  control: DefaultControl;
  /**
   * What a new connection gets today when nothing is stored. Shown as the
   * value, and the stored value is dropped when it equals this, so the store
   * only ever holds a choice the user actually made.
   */
  default: DefaultValue;
}

/** What each dialect lets a user preset for new connections (see `registry.ts`). */
export type ConnectionDefaultsCapabilities<D extends string = DialectId> = {
  readonly dialect: D;
  readonly fields: readonly ConnectionDefaultField[];
};
