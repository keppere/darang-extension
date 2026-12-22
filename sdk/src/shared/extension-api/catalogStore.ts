// ──────────────────────────────────────────────
// An extension's store page data in the catalog (docs/EXTENSION_STORE_PLAN.md §3.3): the text written in
// `extensions/<id>/store/store.json`, its screenshots, and what the package runs (derived from its signed manifest at
// publish). The app shows all of it as plain text. Each field is checked on its own, so one malformed field is dropped
// and the rest of the store page (and the catalog entry) stays. darang-server applies the same limits at publish.
// ──────────────────────────────────────────────

import { isRecord } from '@shared/utils/guards';

export interface CatalogScreenshot {
  url: string;
  caption: string;
  width: number;
  height: number;
}

/** What the package runs, from its signed manifest: the store's stand-in for "data safety". */
export interface CatalogStoreAccess {
  /** It ships compiled native code (a driver add-on), so its package is built per platform. */
  nativeCode: boolean;
  /** It runs database driver code in Darang's database worker process. */
  databaseWorker: boolean;
  /** Its own background processes, by name. */
  workerProcesses: string[];
  /** Tables it keeps in Darang's local database. */
  localTables: string[];
  /** The prefixes of its own channels between the window and the main process. */
  ipcPrefixes: string[];
}

export interface CatalogStore {
  tagline?: string;
  about?: string;
  features?: string[];
  tags?: string[];
  screenshots?: CatalogScreenshot[];
  access?: CatalogStoreAccess;
  /** When the store text was last published (ISO). */
  updatedAt?: string;
}

export const STORE_LIMITS = {
  tagline: 100,
  about: 1500,
  features: 10,
  feature: 140,
  tags: 8,
  tag: 24,
  screenshots: 8,
  caption: 140,
  imageSide: 4096,
  accessList: 32,
  accessName: 64
} as const;

/**
 * Screenshots the app shows: files under `media/<id>/` on the default branch of the public `keppere/darang-releases`
 * repository (the plan's decision on image hosting), the extension's own folder only. Images are drawn with `<img>`,
 * never fetched by script.
 */
export function screenshotUrl(extensionId: string, fileName: string): string {
  return `https://raw.githubusercontent.com/keppere/darang-releases/main/media/${extensionId}/${fileName}`;
}

const SCREENSHOT_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.webp$/;
const TAG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ACCESS_NAME = /^[A-Za-z0-9_:.-]+$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export function isScreenshotFileName(fileName: string): boolean {
  return SCREENSHOT_FILE.test(fileName) && !fileName.includes('..');
}

export function isAllowedScreenshotUrl(url: string, extensionId: string): boolean {
  const prefix = screenshotUrl(extensionId, '');
  return url.startsWith(prefix) && isScreenshotFileName(url.slice(prefix.length));
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : undefined;
}

/** A list whose every item passes; one bad item, or too many, drops the whole list. */
function list<T>(
  value: unknown,
  max: number,
  item: (raw: unknown) => T | undefined
): T[] | undefined {
  if (!Array.isArray(value) || value.length > max) return undefined;
  const items = value.map(item);
  return items.every((parsed): parsed is T => parsed !== undefined) ? items : undefined;
}

function imageSide(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= STORE_LIMITS.imageSide
    ? value
    : undefined;
}

function screenshot(value: unknown, extensionId: string): CatalogScreenshot | undefined {
  if (!isRecord(value)) return undefined;
  const caption = text(value.caption, STORE_LIMITS.caption);
  const width = imageSide(value.width);
  const height = imageSide(value.height);
  const { url } = value;
  if (typeof url !== 'string' || !isAllowedScreenshotUrl(url, extensionId)) return undefined;
  if (caption === undefined || width === undefined || height === undefined) return undefined;
  return { url, caption, width, height };
}

function accessNames(value: unknown): string[] | undefined {
  return list(value, STORE_LIMITS.accessList, raw =>
    typeof raw === 'string' && raw.length <= STORE_LIMITS.accessName && ACCESS_NAME.test(raw)
      ? raw
      : undefined
  );
}

function parseAccess(value: unknown): CatalogStoreAccess | undefined {
  if (!isRecord(value)) return undefined;
  const { nativeCode, databaseWorker } = value;
  const workerProcesses = accessNames(value.workerProcesses);
  const localTables = accessNames(value.localTables);
  const ipcPrefixes = accessNames(value.ipcPrefixes);
  if (typeof nativeCode !== 'boolean' || typeof databaseWorker !== 'boolean') return undefined;
  if (!workerProcesses || !localTables || !ipcPrefixes) return undefined;
  return { nativeCode, databaseWorker, workerProcesses, localTables, ipcPrefixes };
}

/**
 * The store data of the catalog entry `extensionId`, keeping each field that passes its checks. Undefined when nothing
 * is left, so an entry without store data reads the same as one from an older catalog.
 */
export function parseCatalogStore(value: unknown, extensionId: string): CatalogStore | undefined {
  if (!isRecord(value)) return undefined;
  const tagline = text(value.tagline, STORE_LIMITS.tagline);
  const about = text(value.about, STORE_LIMITS.about);
  const features = list(value.features, STORE_LIMITS.features, raw =>
    text(raw, STORE_LIMITS.feature)
  );
  const tags = list(value.tags, STORE_LIMITS.tags, raw =>
    typeof raw === 'string' && raw.length <= STORE_LIMITS.tag && TAG.test(raw) ? raw : undefined
  );
  const screenshots = list(value.screenshots, STORE_LIMITS.screenshots, raw =>
    screenshot(raw, extensionId)
  );
  const access = parseAccess(value.access);
  const { updatedAt } = value;
  const store: CatalogStore = {
    ...(tagline !== undefined && { tagline }),
    ...(about !== undefined && { about }),
    ...(features !== undefined && { features }),
    ...(tags !== undefined && { tags }),
    ...(screenshots !== undefined && { screenshots }),
    ...(access !== undefined && { access }),
    ...(typeof updatedAt === 'string' && ISO_TIME.test(updatedAt) && { updatedAt })
  };
  return Object.keys(store).length > 0 ? store : undefined;
}
