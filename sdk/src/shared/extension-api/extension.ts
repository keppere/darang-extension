import type { ActivationEvent } from './activation';
import type { LocalTableDef } from './localTables';

/** A launcher entry declared in the manifest so it appears before the extension activates (B3). */
export interface ManifestLauncherItem {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly keywords?: readonly string[];
  /** `window` closes the launcher and opens a window or tab; `list` renders rows inside the launcher. */
  readonly kind?: 'window' | 'list';
}

/** A database dialect declared in the manifest so pickers, settings and ownership work before activation (B3). */
export interface ManifestDialect {
  readonly id: string;
  readonly label: string;
  readonly blurb: string;
  readonly pickerOrder: number;
  readonly settingsOrder?: number;
  readonly navigatorOrder?: number;
  /** URI schemes that trigger lazy activation when pasted into the connection picker. */
  readonly uriSchemes?: readonly string[];
  /** File extensions (e.g. `.db`) that trigger lazy activation when pasted into the connection picker. */
  readonly fileExtensions?: readonly string[];
  /**
   * Keys of a `key=value;…` connection string (ADO.NET style, lowercase, e.g. `data source`) that trigger lazy activation
   * when one of them opens a pair of the pasted text.
   */
  readonly connectionStringKeys?: readonly string[];
}

/** A Settings window page declared in the manifest so the sidebar and search list it before activation (B3). */
export interface ManifestSettingsPage {
  readonly id: string;
  readonly title: string;
  readonly group: string;
  readonly intro: string;
  readonly terms?: readonly string[];
  /** Present for a dialect's connection-defaults page (fires `onDialect:<dialect>`). */
  readonly dialect?: string;
  /** Present for a connection-kind page (fires `onConnectionKind:<connectionKind>`). */
  readonly connectionKind?: string;
  readonly order?: number;
}

export interface ExtensionManifest {
  readonly id: string;
  readonly label: string;
  /** One or two sentences for the Extensions list and detail page; the catalog carries it too (≤ 500 characters). */
  readonly description?: string;
  /** The extension's own version (semver), written into its package (docs/RUNTIME_EXTENSIONS_PLAN.md K1). */
  readonly version: string;
  readonly kind?: 'dialect';
  /** When this extension activates; omitted means `['startup']` (docs/ARCHITECTURE_PLAN.md §3.4, B3). */
  readonly activation?: readonly ActivationEvent[];
  readonly nativeDependencies?: readonly string[];
  /** IPC this extension owns (docs/EXTENSIONS_PLAN.md D6). Checked against core and other extensions by `ipc.ts`. */
  readonly ipc?: ExtensionIpcManifest;
  /**
   * Utility-process entries, output name → file under the extension folder (`{ 'my-worker': 'main/my.worker.ts' }`).
   * `electron.vite.config.ts` builds each as `out/main/<name>.js`, the path `utilityProcess.fork` opens.
   */
  readonly workers?: Readonly<Record<string, string>>;
  /**
   * Non-database kinds of `connections` row this extension owns (its `dialect` column value). Database code never sees
   * them: `connection:list` leaves them out and sync asks the server for them by name.
   */
  readonly connectionKinds?: readonly ExtensionConnectionKind[];
  /** Database dialects this extension provides (read before activation for pickers, settings and ownership). */
  readonly dialects?: readonly ManifestDialect[];
  readonly documentKinds?: readonly string[];
  /** Launcher apps this extension contributes (read before activation so the launcher lists them lazily). */
  readonly launcherItems?: readonly ManifestLauncherItem[];
  /** Settings pages this extension contributes (read before activation so Settings lists and searches them lazily). */
  readonly settingsPages?: readonly ManifestSettingsPage[];
  /**
   * Tables in the local database, created when it opens. Declared on the manifest (and copied into a package's signed
   * manifest) because main reads them before any extension activates.
   */
  readonly localTables?: readonly LocalTableDef[];
  /**
   * Modules the DB worker imports to open a database tunnel itself, by tunnel provider id → file under the extension
   * folder. The module exports `openWorkerTunnel` (`WorkerTunnelOpener`).
   */
  readonly dbTunnelOpeners?: Readonly<Record<string, string>>;
}

export interface ExtensionConnectionKind {
  /** The `dialect` column value of the kind's rows. */
  readonly id: string;
  /**
   * A server from before the `x-darang-included` header returns this kind's rows when asked, so its listing covers
   * them and a pull may clean them up.
   */
  readonly listedByLegacyServers?: boolean;
  /**
   * The field a database connection sets to go through one of this kind's items (`TunnelSourceDef.configKey`). Recorded,
   * so the connection dialog can name the extension a saved tunnel needs while it is not installed.
   */
  readonly tunnelConfigKey?: string;
  /** Display metadata for the connection picker before the extension activates. */
  readonly label?: string;
  readonly blurb?: string;
  readonly family?: 'database' | 'remote';
  readonly order?: number;
}

export interface ExtensionIpcManifest {
  /** Channel prefixes, each ending in `:` (`kube:`). Every channel and event the extension uses starts with one. */
  readonly prefixes: readonly string[];
  /**
   * Events that carry `MessagePort`s. Preload can't hand a port across the context bridge, so it re-posts
   * these to the page as a window message (`EXTENSION_PORT_MESSAGE`); listed here so preload listens before one arrives.
   */
  readonly portEvents?: readonly string[];
}

export interface MainExtension<Ctx> {
  readonly manifest: ExtensionManifest;
  activate(ctx: Ctx): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}

export interface RendererExtension<Ctx> {
  readonly manifest: ExtensionManifest;
  activate(ctx: Ctx): void;
}
