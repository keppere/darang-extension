import type { AIAppContext } from '@shared/types/ai.types';
import type { ExtensionAiContribution } from './ai';
import type { DocumentKindCore } from './documentKinds';
import type { ExtensionManifest } from './extension';
import { createRegistry, type Disposable } from './registry';

/** Shared runtime metadata registered by an extension in both main and renderer hosts. */
export interface ExtensionSharedContribution {
  readonly manifest: ExtensionManifest;
  readonly order: number;
  readonly documentKind?: DocumentKindCore;
  readonly ai?: ExtensionAiContribution<AIAppContext>;
  readonly aiOpenTabKinds?: readonly string[];
  readonly launcherAppIds?: readonly string[];
}

interface RegisteredSharedContribution {
  readonly id: string;
  readonly contribution: ExtensionSharedContribution;
}

const registry = createRegistry<RegisteredSharedContribution>('sharedContributions');

let cachedContributions: readonly ExtensionSharedContribution[] | undefined;

function invalidateCache(): void {
  cachedContributions = undefined;
}

/**
 * Registers an extension's shared contribution. Registering the same object again is a no-op: the vitest setup registers
 * every contribution up front and tests may activate the extension again.
 */
export function registerSharedContribution(contribution: ExtensionSharedContribution): Disposable {
  const id = contribution.manifest.id;
  if (registry.get(id)?.contribution === contribution) return { dispose: () => undefined };
  const kindId = contribution.documentKind?.id;
  const duplicate =
    kindId === undefined
      ? undefined
      : registry.list().find(entry => entry.contribution.documentKind?.id === kindId);
  if (duplicate) {
    throw new Error(`document kind "${kindId}" is already registered by "${duplicate.id}"`);
  }
  const handle = registry.register({ id, contribution });
  invalidateCache();
  let disposed = false;
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      handle.dispose();
      invalidateCache();
    }
  };
}

/** Lists all currently registered shared contributions sorted by `order`. */
export function installedSharedContributions(): readonly ExtensionSharedContribution[] {
  if (cachedContributions === undefined) {
    cachedContributions = registry
      .list()
      .map(entry => entry.contribution)
      .sort((a, b) => a.order - b.order);
  }
  return cachedContributions;
}

/** Memoizes a derived value against changes in `installedSharedContributions()`. */
export function memoBySharedContributions<T>(compute: () => T): () => T {
  let lastContributions: readonly ExtensionSharedContribution[] | undefined;
  let hasValue = false;
  let cachedValue: T;
  return () => {
    const current = installedSharedContributions();
    if (!hasValue || current !== lastContributions) {
      cachedValue = compute();
      lastContributions = current;
      hasValue = true;
    }
    return cachedValue;
  };
}

/** Lists core metadata for all document kinds contributed by registered extensions. */
export const installedDocumentKinds = memoBySharedContributions((): readonly DocumentKindCore[] =>
  installedSharedContributions()
    .map(contribution => contribution.documentKind)
    .filter((kind): kind is DocumentKindCore => kind !== undefined)
);

const documentKindMap = memoBySharedContributions(
  () => new Map(installedDocumentKinds().map(kind => [kind.id, kind]))
);

/** Looks up core metadata for a document kind by ID, or returns `undefined` if not registered. */
export function documentKindCore(id: string): DocumentKindCore | undefined {
  return documentKindMap().get(id);
}
