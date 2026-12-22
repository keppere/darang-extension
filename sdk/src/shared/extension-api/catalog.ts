// ──────────────────────────────────────────────
// The extension catalog darang-server serves (docs/RUNTIME_EXTENSIONS_PLAN.md §3.7): its shape and the checks a reply
// must pass. The server is not trusted with code (the package signature is), but its reply still decides what the app
// offers and names, so anything malformed is dropped rather than shown.
// ──────────────────────────────────────────────

import { isRecord } from '@shared/utils/guards';
import { parseCatalogStore, type CatalogStore } from './catalogStore';
import { isExtensionId, isPackageVersion } from './packageManifest';

/** What an extension contributes, so data whose extension this device never had can be named and classified. */
export interface CatalogProvides {
  dialects: string[];
  connectionKinds: string[];
  documentKinds: string[];
}

export interface CatalogPackage {
  version: string;
  platform: string;
  engines: string;
  size: number;
  sha256: string;
  url: string;
  publishedAt: string;
}

interface CatalogEntryHead {
  id: string;
  label: string;
  description: string | null;
  kind: 'dialect' | 'feature';
  provides: CatalogProvides;
  /**
   * The extension's `icon.svg`, so an extension that is not installed shows its own icon. Drawn only as an image (an
   * `<img>` or a CSS mask), where nothing in an SVG runs.
   */
  icon?: string;
  /** Its store page: tagline, about text, screenshots, what it runs. Absent from an older catalog. */
  store?: CatalogStore;
}

/** `compatible: false` explains why nothing installs: a newer Darang (`minApi`), no build for this API yet, or none for this platform. */
export type CatalogEntry = CatalogEntryHead &
  (
    | { compatible: true; package: CatalogPackage }
    | { compatible: false; reason: 'host'; minApi: string }
    | { compatible: false; reason: 'outdated' }
    | { compatible: false; reason: 'platform' }
  );

export interface ExtensionCatalog {
  extensions: CatalogEntry[];
  /** Revoked packages as `id@version`: never loaded, even when already installed. */
  revoked: string[];
  /** When this device last read it from the server (ISO). */
  fetchedAt: string;
}

/**
 * Package URLs the app follows: release assets of `keppere/darang-releases` on github.com only (plan §4, Transport).
 * GitHub's own redirect to its asset storage is followed by the downloader, not listed here.
 */
const PACKAGE_URL =
  /^https:\/\/github\.com\/keppere\/darang-releases\/releases\/download\/[A-Za-z0-9._%-]+\/[A-Za-z0-9._%-]+\.dxt$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const LABEL_MAX = 80;
/** The largest icon the catalog carries (the publish script and darang-server check it too). */
export const MAX_ICON_BYTES = 16 * 1024;

export function isAllowedPackageUrl(url: string): boolean {
  return PACKAGE_URL.test(url);
}

/**
 * The e2e harness's own server origin (main passes it only in e2e test mode, never in a packaged build): a spec serves
 * packages from a local catalog there.
 */
export interface CatalogParseOptions {
  testOrigin?: string;
}

function isTestPackageUrl(url: string, testOrigin: string | undefined): boolean {
  if (testOrigin === undefined) return false;
  try {
    return new URL(url).origin === new URL(testOrigin).origin && url.endsWith('.dxt');
  } catch {
    return false;
  }
}

function idList(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  return Array.isArray(value) &&
    value.every(item => typeof item === 'string' && isExtensionId(item))
    ? [...value]
    : undefined;
}

function parseProvides(value: unknown): CatalogProvides | undefined {
  if (!isRecord(value)) return undefined;
  const dialects = idList(value.dialects);
  const connectionKinds = idList(value.connectionKinds);
  const documentKinds = idList(value.documentKinds);
  if (!dialects || !connectionKinds || !documentKinds) return undefined;
  return { dialects, connectionKinds, documentKinds };
}

/** An icon that is not a small SVG document is dropped; the entry itself stays. */
function parseIcon(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trimStart().startsWith('<svg')) return undefined;
  return new TextEncoder().encode(value).length <= MAX_ICON_BYTES ? value : undefined;
}

function parsePackage(value: unknown, options: CatalogParseOptions): CatalogPackage | undefined {
  if (!isRecord(value)) return undefined;
  const { version, platform, engines, size, sha256, url, publishedAt } = value;
  if (
    typeof version !== 'string' ||
    !isPackageVersion(version) ||
    typeof platform !== 'string' ||
    typeof engines !== 'string' ||
    typeof size !== 'number' ||
    !Number.isInteger(size) ||
    size <= 0 ||
    typeof sha256 !== 'string' ||
    !SHA256_HEX.test(sha256) ||
    typeof url !== 'string' ||
    (!isAllowedPackageUrl(url) && !isTestPackageUrl(url, options.testOrigin)) ||
    typeof publishedAt !== 'string'
  ) {
    return undefined;
  }
  return { version, platform, engines, size, sha256, url, publishedAt };
}

function parseEntry(value: unknown, options: CatalogParseOptions): CatalogEntry | undefined {
  if (!isRecord(value)) return undefined;
  const { id, label, description, kind, provides, compatible } = value;
  const parsedProvides = parseProvides(provides);
  const icon = parseIcon(value.icon);
  if (
    typeof id !== 'string' ||
    !isExtensionId(id) ||
    typeof label !== 'string' ||
    label.length === 0 ||
    label.length > LABEL_MAX ||
    (description !== null && description !== undefined && typeof description !== 'string') ||
    (kind !== 'dialect' && kind !== 'feature') ||
    !parsedProvides
  ) {
    return undefined;
  }
  const head: CatalogEntryHead = {
    id,
    label,
    description: typeof description === 'string' ? description : null,
    kind,
    provides: parsedProvides,
    ...(icon !== undefined && { icon })
  };
  const store = parseCatalogStore(value.store, id);
  if (store) head.store = store;
  if (compatible === true) {
    const pkg = parsePackage(value.package, options);
    return pkg ? { ...head, compatible: true, package: pkg } : undefined;
  }
  if (
    value.reason === 'host' &&
    typeof value.minApi === 'string' &&
    isPackageVersion(value.minApi)
  ) {
    return { ...head, compatible: false, reason: 'host', minApi: value.minApi };
  }
  if (value.reason === 'outdated' || value.reason === 'platform') {
    return { ...head, compatible: false, reason: value.reason };
  }
  return undefined;
}

/**
 * A catalog reply (or a cached copy), keeping only the entries that pass every check. Throws when the reply as a whole
 * is not a catalog, so a broken server never replaces the last good copy.
 */
export function parseCatalog(
  value: unknown,
  fetchedAt: string,
  options: CatalogParseOptions = {}
): ExtensionCatalog {
  if (!isRecord(value) || !Array.isArray(value.extensions) || !Array.isArray(value.revoked)) {
    throw new Error('Not an extension catalog.');
  }
  const extensions = value.extensions
    .map(entry => parseEntry(entry, options))
    .filter((entry): entry is CatalogEntry => entry !== undefined);
  const revoked = value.revoked.filter(
    (item): item is string =>
      typeof item === 'string' && /^[a-z][a-z0-9-]{0,63}@\d+\.\d+\.\d+$/.test(item)
  );
  return { extensions, revoked, fetchedAt };
}
