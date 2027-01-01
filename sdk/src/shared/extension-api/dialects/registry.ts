import type { DialectId } from '@shared/types/connection.types';
import { ANSI_DIALECT } from '@core/dialects/ansi/ansiDialect';
import { completeDialectCore } from '@core/dialects/completeDialectCore';
import { createRegistry, type Disposable } from '../registry';
import type { DialectCore, DialectCoreCaps } from './core';

// The dialects this process knows: each installed dialect package registers its core when it activates (main and
// renderer) or when its adapter loads (DB worker). Nothing here names a dialect.
const cores = createRegistry<DialectCore>('dialects');

/**
 * Registers a dialect's core. Registering the same object again is a no-op: tests register every pack up front and
 * may activate one of them again.
 */
export function registerDialectCore(core: DialectCore): Disposable {
  const complete = completeDialectCore(core);
  if (cores.get(core.id) === complete) return { dispose: () => undefined };
  return cores.register(complete);
}

/** The installed dialect `id`, or undefined when no package provides it. */
export function dialectCore(id: DialectId): DialectCore | undefined {
  return cores.get(id);
}

/** The dialect's name; its id when it is not installed. */
export function dialectLabel(id: DialectId): string {
  return cores.get(id)?.manifest.label ?? id;
}

export function isDialectInstalled(id: DialectId): boolean {
  return cores.get(id) !== undefined;
}

/** Every installed dialect, in the order the packages activated. */
export function installedDialects(): readonly DialectCore[] {
  return cores.list();
}

/**
 * The rules SQL for `id` is read and written by: its pack, or the core ANSI profile when it is not installed (or is the
 * fallback itself). For capability lookups only; code that needs the database itself checks `dialectCore`.
 */
export function dialectRules(id: DialectId): DialectCore {
  return cores.get(id) ?? ANSI_DIALECT;
}

/** One capability area of `id`'s rules (see `dialectRules`). */
export function dialectCaps<K extends keyof DialectCoreCaps>(
  id: DialectId,
  area: K
): DialectCoreCaps[K] {
  return dialectRules(id).caps[area];
}

/** Installed dialects sorted for one of the host's lists (`DialectCore.order`). */
export function orderedDialects(list: keyof DialectCore['order']): readonly DialectCore[] {
  return [...cores.list()].sort((a, b) => a.order[list] - b.order[list]);
}
