// Extension source folders other extensions may import (docs/RUNTIME_EXTENSIONS_PLAN.md §7, decision 13). The import is
// resolved at build time: the importing package bundles its own copy, so it never needs the owner installed. `halves`
// names the importing halves allowed: a renderer folder may reach only renderer code.
export const SHARED_EXTENSION_SOURCES = [
  { folder: 'dialect-sqlite/shared/family', halves: ['shared', 'main', 'worker', 'renderer'] },
  { folder: 'dialect-sqlite/renderer/family', halves: ['renderer'] }
];

/** Whether an `@ext/...` specifier imported from an extension's `half` resolves into a shared source folder. */
export function isSharedExtensionSource(specifier, half) {
  return SHARED_EXTENSION_SOURCES.some(
    source =>
      source.halves.includes(half) &&
      (specifier === `@ext/${source.folder}` || specifier.startsWith(`@ext/${source.folder}/`))
  );
}
