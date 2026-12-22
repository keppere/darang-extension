// ──────────────────────────────────────────────
// What a package runs, read from its signed manifest: the store page's "What it can access"
// (docs/EXTENSION_STORE_PLAN.md §3.5). The publish script sends it with the catalog's store page; the app derives the
// same for a loaded package, so a file install the catalog does not describe shows it too.
// ──────────────────────────────────────────────

import type { CatalogStoreAccess } from './catalogStore';
import type { PackageManifest } from './packageManifest';

/** The parts of a manifest that say what the package runs. */
export type PackageAccessSource = Pick<
  PackageManifest,
  'files' | 'processes' | 'workers' | 'localTables' | 'ipc'
>;

export function packageAccess(manifest: PackageAccessSource): CatalogStoreAccess {
  return {
    nativeCode: Object.values(manifest.files).some(entry => entry.native === true),
    databaseWorker: manifest.processes.includes('worker'),
    workerProcesses: Object.keys(manifest.workers ?? {}).sort(),
    localTables: (manifest.localTables ?? []).map(table => table.name).sort(),
    ipcPrefixes: [...(manifest.ipc?.prefixes ?? [])].sort()
  };
}
