import { createRegistry, type Disposable } from '../registry';
import type { KindCore, RemoteKindId } from './core';
import type { RemoteKindWords } from '../remoteKinds';
import type { ShellCommandClassifier } from '../shellRisk';

// The connection kinds this process knows: each installed kind package registers its core when it activates (main and
// renderer). Nothing here names a kind (docs/RUNTIME_EXTENSIONS_PLAN.md K5, decision 14).
const cores = createRegistry<KindCore>('connection kinds');

/**
 * Registers a kind's core. Registering the same object again is a no-op: tests register every core up front and may
 * activate the kind's extension again.
 */
export function registerKindCore(core: KindCore): Disposable {
  if (cores.get(core.id) === core) return { dispose: () => undefined };
  return cores.register(core);
}

/** The installed kind `id`, or undefined when no package provides it. */
export function kindCore(id: RemoteKindId): KindCore | undefined {
  return cores.get(id);
}

export function isKindInstalled(id: string): boolean {
  return cores.get(id) !== undefined;
}

/** Every installed kind, by `KindCore.order` (packages activate in id order, which is not the picker's). */
export function installedKinds(): readonly KindCore[] {
  return [...cores.list()].sort((a, b) => a.order - b.order);
}

/** The installed kinds' ids, in order. */
export function installedKindIds(): readonly RemoteKindId[] {
  return installedKinds().map(core => core.id);
}

/** The installed kind an audited operation acted on: by its id, or by a legacy operation kind it declares. */
export function kindForOperation(operationKind: string): KindCore | undefined {
  return (
    cores.get(operationKind) ??
    installedKinds().find(core => core.legacyOperationKinds?.includes(operationKind))
  );
}

/** How the assistant names `id`; the id itself when the kind is not installed (a saved item whose package is gone). */
export function kindWords(id: RemoteKindId): RemoteKindWords {
  return (
    cores.get(id)?.words ?? {
      label: id,
      noun: id,
      userStep: `Install the extension for "${id}" in Darang, then try again.`,
      tabKindPrefix: id
    }
  );
}

/** The installed kinds' classifier for the shell command `name`, if one classifies it. */
export function kindShellClassifier(name: string): ShellCommandClassifier | undefined {
  for (const core of installedKinds()) {
    if (Object.hasOwn(core.shellClassifiers, name)) return core.shellClassifiers[name];
  }
  return undefined;
}

/**
 * `compute`, re-run only when the installed kinds change: a host list built from them keeps its identity between calls
 * (a React subscription keyed on it does not re-subscribe every render).
 */
export function memoByKinds<T>(compute: () => T): () => T {
  let seen: readonly KindCore[] | undefined;
  let value: T;
  return () => {
    const current = cores.list();
    if (seen && seen.length === current.length && seen.every((core, i) => core === current[i])) {
      return value;
    }
    value = compute();
    seen = current;
    return value;
  };
}

/** One value per installed kind, by id. */
export function perInstalledKind<T>(
  valueOf: (kind: RemoteKindId) => T
): Readonly<Record<RemoteKindId, T>> {
  return Object.fromEntries(installedKindIds().map(kind => [kind, valueOf(kind)]));
}
