import { isRecord } from '@shared/utils/guards';
import { parseExtensionIpcLists } from '@shared/types/extensionIpcLists.types';
import type { ActivationEvent } from './activation';
import type { CatalogStoreAccess } from './catalogStore';
import type {
  ExtensionConnectionKind,
  ManifestDialect,
  ManifestLauncherItem,
  ManifestSettingsPage
} from './extension';

// What crosses process boundaries about loaded extension packages (docs/RUNTIME_EXTENSIONS_PLAN.md §3.3–3.5).

/** The privileged scheme the renderer loads package files from: `darang-ext://<id>/<version>/<path>`. */
export const EXTENSION_SCHEME = 'darang-ext';

export function packageFileUrl(id: string, version: string, path: string): string {
  return `${EXTENSION_SCHEME}://${id}/${version}/${path}`;
}

/**
 * A module of a package main verified, for another process to import: the package folder, the module's path in it, and
 * the hash of the `manifest.json` main checked the signature of. That process trusts the folder only if its manifest
 * still has that hash, then checks every file it loads from it (`moduleIntegrity.ts`).
 */
export interface PackageModuleRef {
  dir: string;
  entry: string;
  manifestSha256: string;
}

/** A loaded package as the renderer sees it (`extensions:list`). */
export interface ExtensionPackageInfo {
  id: string;
  label: string;
  description?: string;
  version: string;
  kind: 'dialect' | 'feature';
  /** Shipped with the app (it can't be uninstalled) or installed by the user. */
  source: 'bundled' | 'installed';
  /** `darang-ext://` URLs of `renderer/index.js` and `renderer/style.css`, when the package has a renderer half. */
  renderer?: { entryUrl: string; styleUrl?: string };
  /** `darang-ext://` URL of `icon.svg`, when the package ships one. */
  iconUrl?: string;
  /** What it runs, from its manifest: the detail page's "What it can access" when the catalog has none. */
  access: CatalogStoreAccess;
  /** When this package activates; omitted means `['startup']` (B3). */
  activation?: readonly ActivationEvent[];
  /** Manifest-declared lists so launcher, pickers and settings work before activation (B3). */
  connectionKinds?: readonly ExtensionConnectionKind[];
  dialects?: readonly ManifestDialect[];
  documentKinds?: readonly string[];
  launcherItems?: readonly ManifestLauncherItem[];
  settingsPages?: readonly ManifestSettingsPage[];
  /** The user turned it off: it is loaded (and listed) but does not activate, here or at the next start. */
  disabled?: boolean;
}

/** Result of `extensions:activate` in main: extensions whose main half crashed so the renderer skips them (B2+B3). */
export interface ExtensionActivationResult {
  crashed: string[];
}

/** What the confirm shows before an uninstall (`extensions:uninstall-plan`, plan §3.6). */
export interface ExtensionUninstallPlan {
  id: string;
  label: string;
  /** Where the loaded package came from; undefined when it did not load this start. */
  source?: 'bundled' | 'installed';
  /** The app ships a copy that loads again after the restart: uninstalling keeps its data (nothing to remove it for). */
  hasBundledCopy: boolean;
  /** Loaded extensions whose `dependsOn` names it: they stop loading after the restart. */
  dependents: { id: string; label: string }[];
  /** The owner's connections (databases, hosts, clusters) that "remove its data" deletes on every device. */
  connections: number;
  /** The owner's documents whose kind belongs to this extension that "remove its data" tombstones. */
  documents: number;
  /** The owner's live connections not owned by this extension whose tunnel points at one of its connections. */
  referencingConnections: number;
  /** Why the uninstall waits for a restart; undefined when the extension stops working at once. */
  restartReason?: string;
}

/**
 * What this machine recorded each extension owns, installed now or not (`extensions:ownership`): what a "not installed"
 * placeholder names (decision 17).
 */
export interface ExtensionOwnership {
  labels: { extensionId: string; label: string }[];
  dialects: { dialect: string; extensionId: string }[];
  documentKinds: { kind: string; extensionId: string }[];
  connectionKinds: { kind: string; extensionId: string }[];
  tunnelFields: { configKey: string; extensionId: string }[];
  /**
   * The `is…Tab` flags 1.5.x saved on a tab of an extension, with the tab kind that reads them now: a record of one stays
   * whole until its extension is installed, and its placeholder names that extension.
   */
  tabKinds: { kind: string; legacyFlag: string; extensionId: string }[];
}

/** The IPC prefixes and port events of every active extension, passed to preload at window creation (§3.4, K7). */
export interface ExtensionIpcLists {
  prefixes: readonly string[];
  portEvents: readonly string[];
}

export const EXTENSION_IPC_ARGUMENT = '--darang-ext-ipc=';

export function encodeExtensionIpcArgument(lists: ExtensionIpcLists): string {
  return `${EXTENSION_IPC_ARGUMENT}${encodeURIComponent(JSON.stringify(lists))}`;
}

/** The lists from preload's `process.argv`; none (every extension channel refused) when the argument is missing or bad. */
export function decodeExtensionIpcArgument(argv: readonly string[]): ExtensionIpcLists {
  const none: ExtensionIpcLists = { prefixes: [], portEvents: [] };
  const arg = argv.find(item => item.startsWith(EXTENSION_IPC_ARGUMENT));
  if (!arg) return none;
  try {
    const parsed: unknown = JSON.parse(
      decodeURIComponent(arg.slice(EXTENSION_IPC_ARGUMENT.length))
    );
    return parseExtensionIpcLists(parsed) ?? none;
  } catch {
    return none;
  }
}

/** How main tells the utility-process bootstrap which verified module to load (`ext-utility-host`). */
export const UTILITY_ENTRY_ARGUMENT = '--darang-ext-entry=';

export function encodeUtilityEntryArgument(entry: PackageModuleRef): string {
  return `${UTILITY_ENTRY_ARGUMENT}${encodeURIComponent(JSON.stringify(entry))}`;
}

/** The entry from the bootstrap's `process.argv`; throws when it is missing or malformed. */
export function decodeUtilityEntryArgument(argv: readonly string[]): PackageModuleRef {
  const arg = argv.find(item => item.startsWith(UTILITY_ENTRY_ARGUMENT));
  const parsed: unknown = arg
    ? JSON.parse(decodeURIComponent(arg.slice(UTILITY_ENTRY_ARGUMENT.length)))
    : undefined;
  if (
    !isRecord(parsed) ||
    typeof parsed.dir !== 'string' ||
    typeof parsed.entry !== 'string' ||
    typeof parsed.manifestSha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(parsed.manifestSha256)
  ) {
    throw new Error('The extension worker was started without a verified entry.');
  }
  return { dir: parsed.dir, entry: parsed.entry, manifestSha256: parsed.manifestSha256 };
}

/**
 * A saved row of a non-database kind whose extension is not installed (a remote host whose extension is missing): listed so it stays
 * visible as a placeholder (docs/RUNTIME_EXTENSIONS_PLAN.md §3.6). Its sealed payload never leaves main.
 */
export interface MissingKindItem {
  id: string;
  name: string;
  kind: string;
  /** Its workspaces, so it shows where its kind's own list would. */
  projects: { id: string }[];
}

/** The extensions the signed-in account uses on any device that this device has not installed (decision 7). */
export interface AccountExtensionOffer {
  /** Extension ids, sorted. Empty when signed out or never synced. */
  notInstalled: string[];
  /** When the account list was last read from the server (ISO), if ever. */
  syncedAt?: string;
}

/** A change made this run that applies at the next start (K7): what "Restart to apply" will do. */
export interface PendingExtensionChange {
  id: string;
  label: string;
  change: 'install' | 'update' | 'uninstall' | 'disable' | 'enable';
  /** The version that loads after the restart (install and update). */
  version?: string;
  /** Why it could not apply without a restart (`liveApplyProblem`). */
  reason?: string;
}

/**
 * Main asks the window to bring an extension's renderer half in or out (`extensions:live`); the window answers with
 * `extensions:live-done` when it has. `activate` carries the package's info so the window can load it; `remove` turns
 * the extension off and forgets it (an update or an uninstall).
 */
export type ExtensionLiveRequest =
  | { requestId: string; action: 'activate'; id: string; info: ExtensionPackageInfo }
  | { requestId: string; action: 'remove'; id: string }
  /** Turn it off but keep it known (the user disabled it). */
  | { requestId: string; action: 'deactivate'; id: string }
  /** Bring a known, disabled extension back. */
  | { requestId: string; action: 'enable'; id: string };

/** Where an install from the catalog or a file stands (`extensions:progress`). */
export type ExtensionProgress =
  | { id: string; phase: 'downloading'; received: number; total: number }
  | { id: string; phase: 'installing' }
  | { id: string; phase: 'installed'; version: string }
  | { id: string; phase: 'failed'; error: string };

/** The Extensions app's view of this device (`extensions:status`). */
export interface ExtensionsStatus {
  /** What applies at the next start. Empty: nothing to restart for. */
  pending: PendingExtensionChange[];
  /** Installs running now, by extension id. */
  busy: ExtensionProgress[];
  /** The first-run picker has not been answered on this device. */
  firstRun: boolean;
  /**
   * Extensions the workspace used before the upgrade from 1.5.x that are not installed yet (decision 6): installing now
   * (see `busy`), offline, or not in the catalog yet. They install on their own once the catalog offers them.
   */
  upgradeWaiting: { id: string; label: string }[];
  /** Installed or bundled packages that did not load, and why: listed in Installed so they can be seen and acted on. */
  notLoaded: NotLoadedExtension[];
  /** Extensions that crashed in this session and are off until the next start: listed as crashed, not as healthy. */
  crashed: ExtensionCrash[];
}

/**
 * Why a package on this device is not running (1.6.0 UAT X-7, X-8, X-9): turned off after crashing at several starts
 * (`turned-off`), withdrawn by the catalog (`withdrawn`), missing an extension it depends on (`needs`), or failing its
 * checks (`invalid`).
 */
export type NotLoadedReason = 'turned-off' | 'withdrawn' | 'needs' | 'invalid';

/** A package that did not load (`ExtensionsStatus.notLoaded`). */
export interface NotLoadedExtension {
  id: string;
  /** The manifest's label when it was read; otherwise the id. */
  label: string;
  version?: string;
  /** Shipped with Darang (it can't be uninstalled) or installed by the user, when boot knew. */
  source?: 'bundled' | 'installed';
  reason: NotLoadedReason;
  /** For `needs`: the extension ids that are not installed. */
  needs?: string[];
  message: string;
}

/** What an install put in place: running now (`live`), or after the next start (`restart`, see `PendingExtensionChange.reason`). */
export interface ExtensionInstallResult {
  id: string;
  label: string;
  version: string;
  applied: 'live' | 'restart';
}

/** Where an extension threw (docs/ARCHITECTURE_PLAN.md §3.4, B2). */
export type ExtensionCrashSite = 'activate' | 'handler' | 'renderer';

/** An extension turned off for this session because it threw (`extensions:crashed`). */
export interface ExtensionCrash {
  id: string;
  label: string;
  site: ExtensionCrashSite;
  message: string;
}

/** An extension turned off until the user turns it on, after it crashed at several starts in a row. */
export interface TurnedOffExtension {
  id: string;
  label: string;
}

/** The crashes of this session and the extensions turned off at boot (`extensions:crashes`). */
export interface ExtensionCrashReport {
  crashes: ExtensionCrash[];
  turnedOff: TurnedOffExtension[];
}

/** How the renderer halves activated at this start (`extensions:renderer-activation`). */
export interface RendererActivationReport {
  activated: string[];
  failed: { id: string; label: string; message: string }[];
}
