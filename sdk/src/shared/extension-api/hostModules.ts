import type { PackageProcess } from './packageManifest';

/** Global key under which the running process installs its `HostModuleTable`. */
export const HOST_MODULE_GLOBAL = '__darangHost' as const;

export type HostModuleKind = 'sync' | 'async';

export interface HostModuleEntry {
  readonly id: string;
  readonly kind: HostModuleKind;
  /**
   * No extension in this repo imports it any more (the host's design notes moved them onto `@host/*`), but packages built
   * against an older host of this major still do, so it stays served until the next major (`hostModules.test.ts` keeps new code
   * off it).
   */
  readonly retired?: true;
}

/**
 * Runtime module bridge filled by the host before any extension package loads.
 * `sync` entries are resolved synchronously via `get`; heavy libraries are `async` and must use `load`.
 */
export interface HostModuleTable {
  get(id: string): unknown;
  load(id: string): Promise<unknown>;
}

// Single global declaration for the entire program.
declare global {
  var __darangHost: HostModuleTable | undefined;
}

/** Modules an extension's `renderer` bundle (and its `shared/` code) may import from the host. */
export const RENDERER_HOST_MODULES = [
  { id: '@host/renderer/cloudDocuments', kind: 'sync' },
  { id: '@host/renderer/connectionDialog', kind: 'sync' },
  { id: '@host/renderer/databaseFiles', kind: 'sync' },
  { id: '@host/renderer/dialects', kind: 'sync' },
  { id: '@host/renderer/define', kind: 'sync' },
  { id: '@host/renderer/dialogs', kind: 'sync' },
  { id: '@host/renderer/explorerMenus', kind: 'sync' },
  { id: '@host/renderer/files', kind: 'sync' },
  { id: '@host/renderer/grid', kind: 'sync' },
  { id: '@host/renderer/gridColumns', kind: 'sync' },
  { id: '@host/renderer/gridDisplay', kind: 'sync' },
  { id: '@host/renderer/gridValues', kind: 'sync' },
  { id: '@host/renderer/homeResources', kind: 'sync' },
  { id: '@host/renderer/homeSearch', kind: 'sync' },
  { id: '@host/renderer/icons', kind: 'sync' },
  { id: '@host/renderer/ipc', kind: 'sync' },
  { id: '@host/renderer/jobs', kind: 'sync' },
  { id: '@host/renderer/launcherApps', kind: 'sync' },
  { id: '@host/renderer/localFiles', kind: 'sync' },
  { id: '@host/renderer/log', kind: 'sync' },
  { id: '@host/renderer/notebookBlocks', kind: 'sync' },
  { id: '@host/renderer/objectEditors', kind: 'sync' },
  { id: '@host/renderer/platform', kind: 'sync' },
  { id: '@host/renderer/query', kind: 'sync' },
  { id: '@host/renderer/recentConnections', kind: 'sync' },
  { id: '@host/renderer/schemaObjects', kind: 'async' },
  { id: '@host/renderer/settings', kind: 'sync' },
  { id: '@host/renderer/sqlCompletion', kind: 'sync' },
  // Monaco, like SqlEditor below.
  { id: '@host/renderer/sqlEditor', kind: 'async' },
  { id: '@host/renderer/sqlKeywords', kind: 'sync' },
  { id: '@host/renderer/tableImport', kind: 'sync' },
  { id: '@host/renderer/tabs', kind: 'sync' },
  { id: '@host/renderer/telemetry', kind: 'sync' },
  { id: '@host/renderer/terminal', kind: 'sync' },
  // Monaco, like sqlEditor above.
  { id: '@host/renderer/textEditor', kind: 'async' },
  { id: '@host/renderer/themeColors', kind: 'sync' },
  { id: '@host/renderer/time', kind: 'sync' },
  { id: '@host/renderer/ui', kind: 'sync' },
  { id: '@host/renderer/uiState', kind: 'sync' },
  { id: '@host/renderer/widgetSources', kind: 'sync' },
  { id: '@host/renderer/workspaceScope', kind: 'sync' },
  // Monaco too, like SqlEditor.
  { id: '@host/renderer/yamlBox', kind: 'async' },
  { id: '@host/shared/aiPolicy', kind: 'sync' },
  { id: '@host/shared/columnType', kind: 'sync', retired: true },
  { id: '@host/shared/dialects', kind: 'sync' },
  { id: '@host/shared/dialects/connectionDefaultFields', kind: 'sync' },
  { id: '@host/shared/dialects/introspectionLog', kind: 'sync' },
  { id: '@host/shared/dialects/registry', kind: 'sync' },
  { id: '@host/shared/dialects/sqlSyntax', kind: 'sync' },
  { id: '@host/shared/dialects/sqlValue', kind: 'sync' },
  { id: '@host/shared/dialects/terminology', kind: 'sync' },
  { id: '@host/shared/shellRisk', kind: 'sync' },
  { id: '@host/shared/sql', kind: 'sync' },
  { id: '@host/shared/sqlTokenizer', kind: 'sync' },
  { id: '@renderer/components/common/ErrorBoundary', kind: 'sync', retired: true },
  // Pulls `monaco-editor` (~8.7 MB) statically; must stay `async` so the boot chunk stays under budget.
  { id: '@renderer/components/common/SqlEditor', kind: 'async', retired: true },
  { id: '@renderer/components/common/StatusVersionBadge', kind: 'sync', retired: true },
  { id: '@renderer/components/common/StrokeIcon', kind: 'sync', retired: true },
  { id: '@renderer/components/common/TerminalFindBar', kind: 'sync', retired: true },
  { id: '@renderer/components/common/TreeHeader', kind: 'sync', retired: true },
  { id: '@renderer/components/common/appIcons', kind: 'sync', retired: true },
  { id: '@renderer/components/common/navRow', kind: 'sync', retired: true },
  // Monaco too, like SqlEditor.
  { id: '@renderer/components/editor/YamlBox', kind: 'async', retired: true },
  { id: '@renderer/components/editor/completion/columnDoc', kind: 'sync', retired: true },
  { id: '@renderer/components/editor/keywords/snippets', kind: 'sync', retired: true },
  { id: '@renderer/components/insights/InsightsChart', kind: 'sync', retired: true },
  { id: '@renderer/components/layout/tab-bar', kind: 'sync', retired: true },
  { id: '@renderer/components/results/AbcGrid', kind: 'sync', retired: true },
  { id: '@renderer/components/results/ResultDrawer', kind: 'sync', retired: true },
  { id: '@renderer/components/results/utils/exportUtils', kind: 'sync', retired: true },
  { id: '@renderer/components/ui', kind: 'sync', retired: true },
  { id: '@renderer/components/ui/Button', kind: 'sync', retired: true },
  { id: '@renderer/components/ui/Checkbox', kind: 'sync', retired: true },
  { id: '@renderer/components/ui/ContextMenu', kind: 'sync', retired: true },
  { id: '@renderer/components/ui/Dialog', kind: 'sync', retired: true },
  { id: '@renderer/components/ui/LogoLoader', kind: 'sync', retired: true },
  { id: '@renderer/components/ui/SegmentedControl', kind: 'sync', retired: true },
  { id: '@renderer/components/ui/Select', kind: 'sync', retired: true },
  { id: '@renderer/components/ui/Tooltip', kind: 'sync', retired: true },
  { id: '@renderer/components/ui/VirtualTree', kind: 'sync', retired: true },
  { id: '@renderer/dialects/connection/registry', kind: 'sync', retired: true },
  { id: '@renderer/dialects/query-execution/registry', kind: 'sync', retired: true },
  { id: '@renderer/dialects/sql-syntax/registry', kind: 'sync', retired: true },
  { id: '@renderer/runtime/mountRegistry', kind: 'sync', retired: true },
  { id: '@renderer/settings/settings.store', kind: 'sync', retired: true },
  { id: '@renderer/settings/shortcut', kind: 'sync', retired: true },
  { id: '@renderer/terminal/cursorClick', kind: 'sync', retired: true },
  { id: '@renderer/terminal/pasteGuard', kind: 'sync', retired: true },
  { id: '@renderer/terminal/terminalKeys', kind: 'sync', retired: true },
  { id: '@renderer/terminal/terminalTheme', kind: 'sync', retired: true },
  { id: '@renderer/utils/domFocus', kind: 'sync', retired: true },
  { id: '@renderer/utils/log', kind: 'sync', retired: true },
  { id: '@renderer/utils/os', kind: 'sync', retired: true },
  { id: '@renderer/utils/recentConnections', kind: 'sync', retired: true },
  { id: '@renderer/utils/resolveThemeColors', kind: 'sync', retired: true },
  { id: '@renderer/utils/size', kind: 'sync', retired: true },
  { id: '@renderer/utils/sql/widgetSqlGuard', kind: 'sync', retired: true },
  { id: '@renderer/utils/temporal', kind: 'sync', retired: true },
  { id: '@shared/utils/async', kind: 'sync' },
  { id: '@shared/utils/cleanObject', kind: 'sync' },
  { id: '@shared/utils/errors', kind: 'sync' },
  { id: '@shared/utils/guards', kind: 'sync' },
  { id: '@shared/utils/localConnection', kind: 'sync' },
  { id: '@shared/utils/math', kind: 'sync' },
  { id: '@shared/utils/utf8Size', kind: 'sync' },
  { id: 'echarts', kind: 'async' },
  { id: 'react', kind: 'sync' },
  { id: 'react-dom', kind: 'sync' },
  { id: 'react/jsx-runtime', kind: 'sync' },
  { id: 'zustand', kind: 'sync' },
  { id: 'zustand/react/shallow', kind: 'sync' },
  { id: 'zustand/vanilla', kind: 'sync' }
] as const satisfies readonly HostModuleEntry[];

/** Modules an extension's `main` bundle (and its `shared/` code) may import from the host. */
export const MAIN_HOST_MODULES = [
  { id: '@electron/utils/keyPath', kind: 'sync', retired: true },
  { id: '@electron/utils/log', kind: 'sync', retired: true },
  { id: '@electron/utils/privateEndpoint', kind: 'sync', retired: true },
  { id: '@host/main/aiTools', kind: 'sync' },
  { id: '@host/main/backup', kind: 'sync' },
  { id: '@host/main/dbTunnels', kind: 'sync' },
  { id: '@host/main/define', kind: 'sync' },
  { id: '@host/main/dialects', kind: 'sync' },
  { id: '@host/main/ipcEvents', kind: 'sync' },
  { id: '@host/main/keyPath', kind: 'sync' },
  { id: '@host/main/localDatabase', kind: 'sync' },
  { id: '@host/main/log', kind: 'sync' },
  { id: '@host/main/privateEndpoint', kind: 'sync' },
  { id: '@host/main/readOnlyQuery', kind: 'sync' },
  { id: '@host/main/sealedConnections', kind: 'sync' },
  { id: '@host/main/terminal', kind: 'sync' },
  { id: '@host/shared/aiPolicy', kind: 'sync' },
  { id: '@host/shared/columnType', kind: 'sync', retired: true },
  { id: '@host/shared/dialects', kind: 'sync' },
  { id: '@host/shared/dialects/connectionDefaultFields', kind: 'sync' },
  { id: '@host/shared/dialects/introspectionLog', kind: 'sync' },
  { id: '@host/shared/dialects/sqlSyntax', kind: 'sync' },
  { id: '@host/shared/dialects/sqlValue', kind: 'sync' },
  { id: '@host/shared/dialects/terminology', kind: 'sync' },
  { id: '@host/shared/shellRisk', kind: 'sync' },
  { id: '@host/shared/sql', kind: 'sync' },
  { id: '@host/shared/sqlTokenizer', kind: 'sync' },
  { id: '@renderer/utils/sql', kind: 'sync', retired: true },
  { id: '@shared/utils/aiDataPolicy', kind: 'sync' },
  { id: '@shared/utils/async', kind: 'sync' },
  { id: '@shared/utils/cleanObject', kind: 'sync' },
  { id: '@shared/utils/errors', kind: 'sync' },
  { id: '@shared/utils/guards', kind: 'sync' },
  { id: '@shared/utils/localConnection', kind: 'sync' },
  { id: '@shared/utils/math', kind: 'sync' },
  { id: '@shared/utils/utf8Size', kind: 'sync' }
] as const satisfies readonly HostModuleEntry[];

/** Modules an extension's `worker` bundle (and its `shared/` code) may import from the host. */
export const WORKER_HOST_MODULES = [
  { id: '@electron/utils/keyPath', kind: 'sync', retired: true },
  { id: '@electron/utils/log', kind: 'sync', retired: true },
  { id: '@electron/utils/privateEndpoint', kind: 'sync', retired: true },
  { id: '@host/main/keyPath', kind: 'sync' },
  { id: '@host/main/log', kind: 'sync' },
  { id: '@host/main/privateEndpoint', kind: 'sync' },
  { id: '@host/shared/columnType', kind: 'sync', retired: true },
  { id: '@host/shared/dialects', kind: 'sync' },
  { id: '@host/shared/dialects/connectionDefaultFields', kind: 'sync' },
  { id: '@host/shared/dialects/introspectionLog', kind: 'sync' },
  { id: '@host/shared/dialects/sqlSyntax', kind: 'sync' },
  { id: '@host/shared/dialects/sqlValue', kind: 'sync' },
  { id: '@host/shared/dialects/terminology', kind: 'sync' },
  { id: '@host/shared/sql', kind: 'sync' },
  { id: '@host/shared/sqlTokenizer', kind: 'sync' },
  { id: '@host/worker/define', kind: 'sync' },
  { id: '@host/worker/dialect', kind: 'sync' },
  { id: '@host/worker/log', kind: 'sync' },
  { id: '@host/worker/tabSessions', kind: 'sync' },
  { id: '@renderer/utils/sql', kind: 'sync', retired: true },
  { id: '@shared/utils/async', kind: 'sync' },
  { id: '@shared/utils/cleanObject', kind: 'sync' },
  { id: '@shared/utils/columnDefault', kind: 'sync' },
  { id: '@shared/utils/errors', kind: 'sync' },
  { id: '@shared/utils/guards', kind: 'sync' },
  { id: '@shared/utils/localConnection', kind: 'sync' },
  { id: '@shared/utils/resultColumns', kind: 'sync' },
  { id: '@shared/utils/utf8Size', kind: 'sync' }
] as const satisfies readonly HostModuleEntry[];

export const HOST_MODULES_BY_PROCESS = {
  renderer: RENDERER_HOST_MODULES,
  main: MAIN_HOST_MODULES,
  worker: WORKER_HOST_MODULES
} as const satisfies Record<PackageProcess, readonly HostModuleEntry[]>;

export type SyncHostModuleId<T extends readonly HostModuleEntry[]> = Extract<
  T[number],
  { kind: 'sync' }
>['id'];

export type AsyncHostModuleId<T extends readonly HostModuleEntry[]> = Extract<
  T[number],
  { kind: 'async' }
>['id'];

/** Build a `HostModuleTable` from typed sync/async registries, enforcing `get` vs `load` semantics. */
export function createHostModuleTable<T extends readonly HostModuleEntry[]>(
  processName: PackageProcess,
  syncModules: Record<SyncHostModuleId<T>, unknown>,
  asyncModules: Record<AsyncHostModuleId<T>, () => Promise<unknown>>
): HostModuleTable {
  const syncMap = new Map<string, unknown>(Object.entries(syncModules));
  const asyncMap = new Map<string, () => Promise<unknown>>(
    Object.entries(asyncModules as Record<string, () => Promise<unknown>>)
  );

  return {
    get(id: string): unknown {
      if (syncMap.has(id)) return syncMap.get(id);
      if (asyncMap.has(id)) {
        throw new Error(`Async ${processName} host module "${id}" must be loaded with load().`);
      }
      throw new Error(`Unknown ${processName} host module "${id}".`);
    },
    load(id: string): Promise<unknown> {
      if (syncMap.has(id)) return Promise.resolve(syncMap.get(id));
      const loader = asyncMap.get(id);
      if (loader) return loader();
      return Promise.reject(new Error(`Unknown ${processName} host module "${id}".`));
    }
  };
}
