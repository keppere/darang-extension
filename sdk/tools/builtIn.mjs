// The extensions the installer carries (docs/RUNTIME_EXTENSIONS_PLAN.md decision 2): SQLite only, because its driver is
// already in the app for the local database, so a new or offline user can open a file on first launch. Every other
// extension is installed from the catalog or from a file. electron-builder.yml ships `out-ext/builtin/<platform>-<arch>/`.
export const BUILT_IN_EXTENSIONS = ['dialect-sqlite'];
