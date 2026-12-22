import { isRecord } from '@shared/utils/guards';

/** The IPC prefixes and port events of the extensions a window may reach (docs/ARCHITECTURE_PLAN.md B4e). */
export interface ExtensionIpcListsValue {
  readonly prefixes: readonly string[];
  readonly portEvents: readonly string[];
}

/** A replacement for a window's lists. `version` only grows, so a late update never undoes a newer one. */
export interface ExtensionIpcListsUpdate extends ExtensionIpcListsValue {
  readonly version: number;
}

/**
 * Main -> window (preload only; the page never sees it, so it is not in `IpcEvents`): the full current lists after an
 * extension was activated, enabled, disabled or removed live.
 */
export const EXTENSION_IPC_LISTS_EVENT = 'extensions:ipc-lists-changed';

/** Preload asks for the current lists once at load, closing the gap between window creation and its first update. */
export const EXTENSION_IPC_LISTS_CHANNEL = 'extensions:ipc-lists';

function isIpcName(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9-]+:[a-z0-9:-]*$/.test(value);
}

/** The lists in `value`, or `undefined` when anything about its shape or names is off (nothing is taken from it then). */
export function parseExtensionIpcLists(value: unknown): ExtensionIpcListsValue | undefined {
  if (!isRecord(value)) return undefined;
  const { prefixes, portEvents } = value;
  if (!Array.isArray(prefixes) || !Array.isArray(portEvents)) return undefined;
  if (!prefixes.every(isIpcName) || !portEvents.every(isIpcName)) return undefined;
  // A prefix must end in ':' and be more than ':' (the same rule as `ipcManifestProblems`).
  if (!prefixes.every(prefix => prefix.length > 1 && prefix.endsWith(':'))) return undefined;
  return { prefixes, portEvents };
}

export function parseExtensionIpcListsUpdate(value: unknown): ExtensionIpcListsUpdate | undefined {
  const lists = parseExtensionIpcLists(value);
  if (!lists || !isRecord(value)) return undefined;
  const { version } = value;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    return undefined;
  }
  return { ...lists, version };
}
