import { isRecord } from '@shared/utils/guards';
import { activationProblems, type ActivationEvent } from './activation';
import type {
  ExtensionConnectionKind,
  ExtensionIpcManifest,
  ManifestDialect,
  ManifestLauncherItem,
  ManifestSettingsPage
} from './extension';
import type { LocalTableDef } from './localTables';

/**
 * The host API an extension package is built against (docs/RUNTIME_EXTENSIONS_PLAN.md K3). Bump the minor for an
 * addition to `@host/*`, a shared module table or a contribution point, the major for a change that breaks a built
 * package. `scripts/extensions/hostApiCheck.mjs` fails CI when the public declarations change without a bump.
 */
export const HOST_API_VERSION = '2.27.0';

/** Format of `manifest.json` itself, so a reader can refuse a package written by a newer packer. */
export const PACKAGE_FORMAT_VERSION = 1;

export const PACKAGE_PROCESSES = ['main', 'worker', 'renderer'] as const;
export type PackageProcess = (typeof PACKAGE_PROCESSES)[number];

/** `any` for a package without native code, else the `process.platform`-`process.arch` it was built for. */
export type PackagePlatform = 'any' | `${string}-${string}`;

export interface PackageFileEntry {
  sha256: string;
  size: number;
  /**
   * A native library, hashed once when it is installed and checked by size and modification time when it loads:
   * hashing a 92 MB native library on every load costs about 230 ms (plan §9, P0).
   */
  native?: boolean;
}

/** `manifest.json` of a `.dxt` package (plan §3.1). Its raw bytes are what `manifest.sig` signs. */
export interface PackageManifest {
  formatVersion: typeof PACKAGE_FORMAT_VERSION;
  id: string;
  label: string;
  description?: string;
  version: string;
  publisher: string;
  /** Which trusted key signed `manifest.sig`. */
  keyId: string;
  engines: { darang: string };
  platform: PackagePlatform;
  kind?: 'dialect';
  /** When this package activates; omitted means `['startup']` (docs/ARCHITECTURE_PLAN.md §3.4, B3). */
  activation?: readonly ActivationEvent[];
  processes: readonly PackageProcess[];
  ipc?: ExtensionIpcManifest;
  /** Utility-process entries, output name → path in the package. */
  workers?: Readonly<Record<string, string>>;
  /** The DB worker's tunnel openers, tunnel provider id → path in the package (`ExtensionManifest.dbTunnelOpeners`). */
  dbTunnelOpeners?: Readonly<Record<string, string>>;
  /** Non-database kinds of `connections` row it owns; main reads them before activation. */
  connectionKinds?: readonly ExtensionConnectionKind[];
  /** Database dialects this package provides; read before activation for pickers, settings and ownership. */
  dialects?: readonly ManifestDialect[];
  documentKinds?: readonly string[];
  /** Launcher apps this package contributes; read before activation. */
  launcherItems?: readonly ManifestLauncherItem[];
  /** Settings pages this package contributes; read before activation. */
  settingsPages?: readonly ManifestSettingsPage[];
  /** Its tables in the local database, created when the database opens (before activation). */
  localTables?: readonly LocalTableDef[];
  /** Extensions that must be installed and enabled for this one to activate. */
  dependsOn?: readonly string[];
  /** Every file in the package except `manifest.json` and `manifest.sig`, path → entry. */
  files: Readonly<Record<string, PackageFileEntry>>;
}

const EXTENSION_ID = /^[a-z][a-z0-9-]{0,63}$/;
/** darang-server refuses a longer catalog description. */
export const DESCRIPTION_MAX = 500;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** An extension id as a manifest may use it (also a safe folder name). */
export function isExtensionId(value: string): boolean {
  return EXTENSION_ID.test(value);
}

/** A package version as a manifest may use it (also a safe folder name). */
export function isPackageVersion(value: string): boolean {
  return SEMVER.test(value);
}
const PLATFORM = /^(any|[a-z0-9]+-[a-z0-9]+)$/;

const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * One segment of a package path that extracts to the same file on every OS: not empty, `.` or `..`, no `:` (an NTFS
 * stream or a drive), no trailing dot or space (Windows drops them), not a Windows device name.
 */
function isSafeSegment(segment: string): boolean {
  return (
    segment !== '' &&
    segment !== '.' &&
    segment !== '..' &&
    !segment.includes(':') &&
    !/[. ]$/.test(segment) &&
    !WINDOWS_DEVICE.test(segment)
  );
}

/** A package-relative path: forward slashes, safe segments (`isSafeSegment`), not absolute, at most 512 characters. */
export function isSafePackagePath(path: string): boolean {
  if (
    path.length === 0 ||
    path.length > 512 ||
    path.startsWith('/') ||
    path.includes('\\') ||
    path.includes('\0')
  ) {
    return false;
  }
  return path.split('/').every(isSafeSegment);
}

const SQL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const LOWERCASE_SQL_IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

function stringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function fileProblems(files: Record<string, unknown>): string[] {
  const problems: string[] = [];
  // macOS and Windows file systems ignore case (and often Unicode form): two such paths would extract to one file.
  const folded = new Set<string>();
  for (const path of Object.keys(files)) {
    const key = path.normalize('NFC').toLowerCase();
    if (folded.has(key))
      problems.push(`file path "${path}" differs from another only by case or Unicode form`);
    folded.add(key);
  }
  for (const [path, entry] of Object.entries(files)) {
    if (!isSafePackagePath(path) || path === 'manifest.json' || path === 'manifest.sig') {
      problems.push(`file path "${path}" is not allowed`);
      continue;
    }
    if (!isRecord(entry) || typeof entry.sha256 !== 'string' || !SHA256_HEX.test(entry.sha256)) {
      problems.push(`file "${path}" has no valid sha256`);
    } else if (
      typeof entry.size !== 'number' ||
      !Number.isSafeInteger(entry.size) ||
      entry.size < 0
    ) {
      problems.push(`file "${path}" has no valid size`);
    } else if (entry.native !== undefined && typeof entry.native !== 'boolean') {
      problems.push(`file "${path}" has an invalid native flag`);
    }
  }
  return problems;
}

function pathMapProblems(value: unknown, field: string, files: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value) || !Object.values(value).every(path => typeof path === 'string'))
    return [`invalid ${field}`];
  if (!isRecord(files)) return [];
  return Object.values(value)
    .filter(path => typeof path === 'string' && !Object.hasOwn(files, path))
    .map(path => `${field} entry "${String(path)}" is not a listed file`);
}

function documentKindProblems(value: unknown): string[] {
  if (value === undefined) return [];
  const isValid =
    Array.isArray(value) &&
    value.every(kind => typeof kind === 'string' && EXTENSION_ID.test(kind)) &&
    new Set(value).size === value.length;
  return isValid ? [] : ['invalid documentKinds'];
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function connectionKindProblems(value: unknown): string[] {
  if (value === undefined) return [];
  const isValid =
    Array.isArray(value) &&
    value.every(
      kind =>
        isRecord(kind) &&
        typeof kind.id === 'string' &&
        EXTENSION_ID.test(kind.id) &&
        (kind.listedByLegacyServers === undefined ||
          typeof kind.listedByLegacyServers === 'boolean') &&
        (kind.tunnelConfigKey === undefined ||
          (typeof kind.tunnelConfigKey === 'string' &&
            /^[a-z][A-Za-z]*$/.test(kind.tunnelConfigKey))) &&
        (kind.label === undefined || isNonEmptyString(kind.label)) &&
        (kind.blurb === undefined || isNonEmptyString(kind.blurb)) &&
        (kind.family === undefined || kind.family === 'database' || kind.family === 'remote') &&
        (kind.order === undefined || isFiniteNumber(kind.order))
    );
  return isValid ? [] : ['invalid connectionKinds'];
}

function dialectManifestProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return ['invalid dialects'];
  const ids = new Set<string>();
  const isValid = value.every(entry => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      !EXTENSION_ID.test(entry.id) ||
      ids.has(entry.id) ||
      !isNonEmptyString(entry.label) ||
      !isNonEmptyString(entry.blurb) ||
      !isFiniteNumber(entry.pickerOrder) ||
      (entry.settingsOrder !== undefined && !isFiniteNumber(entry.settingsOrder)) ||
      (entry.navigatorOrder !== undefined && !isFiniteNumber(entry.navigatorOrder)) ||
      (entry.uriSchemes !== undefined &&
        (!stringList(entry.uriSchemes) ||
          !entry.uriSchemes.every(scheme => /^[a-z][a-z0-9+.-]{0,31}$/.test(scheme)))) ||
      (entry.fileExtensions !== undefined &&
        (!stringList(entry.fileExtensions) ||
          !entry.fileExtensions.every(ext => /^\.[a-z0-9]{1,16}$/.test(ext)))) ||
      (entry.connectionStringKeys !== undefined &&
        (!stringList(entry.connectionStringKeys) ||
          !entry.connectionStringKeys.every(key => /^[a-z][a-z ]{0,31}$/.test(key))))
    ) {
      return false;
    }
    ids.add(entry.id);
    return true;
  });
  return isValid ? [] : ['invalid dialects'];
}

function launcherItemProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return ['invalid launcherItems'];
  const ids = new Set<string>();
  const isValid = value.every(entry => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      !EXTENSION_ID.test(entry.id) ||
      ids.has(entry.id) ||
      !isNonEmptyString(entry.title) ||
      !isNonEmptyString(entry.subtitle) ||
      (entry.keywords !== undefined && !stringList(entry.keywords)) ||
      (entry.kind !== undefined && entry.kind !== 'window' && entry.kind !== 'list')
    ) {
      return false;
    }
    ids.add(entry.id);
    return true;
  });
  return isValid ? [] : ['invalid launcherItems'];
}

function settingsPageProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return ['invalid settingsPages'];
  const ids = new Set<string>();
  const isValid = value.every(entry => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      !EXTENSION_ID.test(entry.id) ||
      ids.has(entry.id) ||
      !isNonEmptyString(entry.title) ||
      !isNonEmptyString(entry.group) ||
      typeof entry.intro !== 'string' ||
      (entry.terms !== undefined && !stringList(entry.terms)) ||
      (entry.dialect !== undefined &&
        (typeof entry.dialect !== 'string' || !EXTENSION_ID.test(entry.dialect))) ||
      (entry.connectionKind !== undefined &&
        (typeof entry.connectionKind !== 'string' || !EXTENSION_ID.test(entry.connectionKind))) ||
      (entry.order !== undefined && !isFiniteNumber(entry.order))
    ) {
      return false;
    }
    ids.add(entry.id);
    return true;
  });
  return isValid ? [] : ['invalid settingsPages'];
}

/**
 * Main runs a package's table DDL on `darang.db` before activation, so it may only create that table and its indexes:
 * `CREATE TABLE IF NOT EXISTS <name> (…)` first, then `CREATE [UNIQUE] INDEX IF NOT EXISTS <index> ON <name>(…)`, nothing
 * else (statements split on `;`, which a column default cannot then contain).
 */
function ddlCreatesOnly(name: string, ddl: string): boolean {
  const statements = ddl
    .split(';')
    .map(statement => statement.trim())
    .filter(statement => statement.length > 0);
  const [table, ...indexes] = statements;
  const createsTable = new RegExp(`^CREATE TABLE IF NOT EXISTS ${name}\\s*\\(`, 'i');
  const createsIndex = new RegExp(
    `^CREATE (UNIQUE )?INDEX IF NOT EXISTS [A-Za-z_][A-Za-z0-9_]* ON ${name}\\s*\\(`,
    'i'
  );
  return (
    table !== undefined &&
    createsTable.test(table) &&
    indexes.every(statement => createsIndex.test(statement))
  );
}

function isLocalTable(table: unknown): boolean {
  if (
    !isRecord(table) ||
    typeof table.name !== 'string' ||
    !LOWERCASE_SQL_IDENTIFIER.test(table.name)
  )
    return false;
  // The database engine reserves the prefix for its own tables.
  if (table.name.startsWith('sqlite_')) return false; // footprint-ignore: the engine's reserved prefix
  if (typeof table.ddl !== 'string' || !ddlCreatesOnly(table.name, table.ddl)) return false;
  const purge = table.purgeWithConnection;
  return (
    purge === undefined ||
    (isRecord(purge) &&
      typeof purge.column === 'string' &&
      SQL_IDENTIFIER.test(purge.column) &&
      typeof purge.userScoped === 'boolean')
  );
}

function localTableProblems(value: unknown): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) && value.every(isLocalTable) ? [] : ['invalid localTables'];
}

/** Every rule a parsed `manifest.json` breaks; empty when it is a valid `PackageManifest`. */
export function packageManifestProblems(value: unknown): string[] {
  if (!isRecord(value)) return ['manifest is not an object'];
  const problems: string[] = [];
  if (value.formatVersion !== PACKAGE_FORMAT_VERSION) problems.push('unsupported formatVersion');
  if (typeof value.id !== 'string' || !EXTENSION_ID.test(value.id)) problems.push('invalid id');
  if (typeof value.label !== 'string' || value.label.length === 0) problems.push('invalid label');
  if (
    value.description !== undefined &&
    (typeof value.description !== 'string' ||
      value.description.length === 0 ||
      value.description.length > DESCRIPTION_MAX)
  ) {
    problems.push('invalid description');
  }
  if (typeof value.version !== 'string' || !SEMVER.test(value.version))
    problems.push('invalid version');
  if (typeof value.publisher !== 'string' || value.publisher.length === 0)
    problems.push('invalid publisher');
  if (typeof value.keyId !== 'string' || value.keyId.length === 0) problems.push('invalid keyId');
  if (!isRecord(value.engines) || typeof value.engines.darang !== 'string')
    problems.push('invalid engines.darang');
  if (typeof value.platform !== 'string' || !PLATFORM.test(value.platform))
    problems.push('invalid platform');
  if (value.kind !== undefined && value.kind !== 'dialect') problems.push('invalid kind');
  problems.push(...activationProblems(value.activation));
  if (
    !stringList(value.processes) ||
    value.processes.length === 0 ||
    !value.processes.every(name => (PACKAGE_PROCESSES as readonly string[]).includes(name))
  ) {
    problems.push('invalid processes');
  }
  if (value.dependsOn !== undefined && !stringList(value.dependsOn))
    problems.push('invalid dependsOn');
  problems.push(...pathMapProblems(value.dbTunnelOpeners, 'dbTunnelOpeners', value.files));
  problems.push(...connectionKindProblems(value.connectionKinds));
  problems.push(...dialectManifestProblems(value.dialects));
  problems.push(...documentKindProblems(value.documentKinds));
  problems.push(...launcherItemProblems(value.launcherItems));
  problems.push(...settingsPageProblems(value.settingsPages));
  problems.push(...localTableProblems(value.localTables));
  if (value.workers !== undefined) {
    if (
      !isRecord(value.workers) ||
      !Object.values(value.workers).every(path => typeof path === 'string')
    ) {
      problems.push('invalid workers');
    }
  }
  if (value.ipc !== undefined) {
    if (!isRecord(value.ipc) || !stringList(value.ipc.prefixes)) problems.push('invalid ipc');
    else if (value.ipc.portEvents !== undefined && !stringList(value.ipc.portEvents))
      problems.push('invalid ipc');
  }
  if (!isRecord(value.files)) problems.push('invalid files');
  else problems.push(...fileProblems(value.files));
  if (isRecord(value.files) && isRecord(value.workers)) {
    for (const path of Object.values(value.workers)) {
      if (typeof path === 'string' && !Object.hasOwn(value.files, path))
        problems.push(`worker "${path}" is not a listed file`);
    }
  }
  return problems;
}

function isPackageManifest(value: unknown): value is PackageManifest {
  return packageManifestProblems(value).length === 0;
}

/** Narrows a parsed `manifest.json`; throws with every problem when it isn't valid. */
export function parsePackageManifest(value: unknown): PackageManifest {
  if (isPackageManifest(value)) return value;
  throw new Error(`Invalid extension manifest: ${packageManifestProblems(value).join('; ')}.`);
}
