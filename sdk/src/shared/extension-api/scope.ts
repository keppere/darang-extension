import { bestEffortSync } from '@shared/utils/async';
import type { Logger } from '@shared/utils/logger';
import type { Disposable } from './registry';

/**
 * Everything one extension registered in one process. The host adds each `ctx.*` registration's disposable here, so
 * dropping the extension is one `dispose()` (docs/B4_UNDOABLE_REGISTRATIONS_PLAN.md §3.1).
 */
export interface ExtensionScope {
  /** Track `disposable`; the returned one disposes it and stops tracking it. Added after `dispose()` it is disposed at once. */
  add(disposable: Disposable): Disposable;
  /** Dispose everything added, last first. One that throws does not stop the rest. Safe to call twice. */
  dispose(): void;
}

export function createExtensionScope(
  extensionId: string,
  log: Pick<Logger, 'debug'>
): ExtensionScope {
  const tracked = new Set<Disposable>();
  let isDisposed = false;

  const disposeOne = (disposable: Disposable): void => {
    bestEffortSync(
      () => disposable.dispose(),
      `dispose a registration of extension ${extensionId}`,
      log
    );
  };

  return {
    add(disposable) {
      if (isDisposed) {
        disposeOne(disposable);
        return { dispose() {} };
      }
      tracked.add(disposable);
      return {
        dispose() {
          if (tracked.delete(disposable)) disposeOne(disposable);
        }
      };
    },
    dispose() {
      if (isDisposed) return;
      isDisposed = true;
      for (const disposable of [...tracked].reverse()) disposeOne(disposable);
      tracked.clear();
    }
  };
}
