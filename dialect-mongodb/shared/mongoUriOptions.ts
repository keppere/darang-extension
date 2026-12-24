// ──────────────────────────────────────────────
// Connection options kept from a URI. An option that is not on this list never reaches the driver: some read files,
// some dial a proxy, some switch off certificate checks.
// ──────────────────────────────────────────────

/** Options passed on as they are, in MongoDB's own spelling (names are matched without case). */
const ALLOWED_OPTIONS = [
  'appName',
  'compressors',
  'directConnection',
  'heartbeatFrequencyMS',
  'journal',
  'loadBalanced',
  'localThresholdMS',
  'maxConnecting',
  'maxIdleTimeMS',
  'maxPoolSize',
  'maxStalenessSeconds',
  'minPoolSize',
  'readConcernLevel',
  'readPreference',
  'readPreferenceTags',
  'replicaSet',
  'retryReads',
  'retryWrites',
  'serverMonitoringMode',
  'serverSelectionTimeoutMS',
  'socketTimeoutMS',
  'srvMaxHosts',
  'srvServiceName',
  'w',
  'waitQueueTimeoutMS',
  'wtimeoutMS',
  'zlibCompressionLevel'
] as const;
export type MongoUriOptionName = (typeof ALLOWED_OPTIONS)[number];

const BY_LOWER_NAME = new Map(ALLOWED_OPTIONS.map(name => [name.toLowerCase(), name]));

/** An allowed option and its value. Only `readPreferenceTags` may come more than once, in order of preference. */
export type MongoUriOption = readonly [name: MongoUriOptionName, value: string];

export interface MongoOptionsReading {
  readonly options: MongoUriOption[];
  /** Names only: a refused value can be a password (`proxyPassword`, `tlsCertificateKeyFilePassword`). */
  readonly ignored: string[];
}

/** `snappy` needs a native module this extension does not ship. */
function withoutSnappy(value: string): string {
  return value
    .split(',')
    .map(name => name.trim())
    .filter(name => name && name.toLowerCase() !== 'snappy')
    .join(',');
}

/** Sorts the options of a URI's query into the ones to keep and the names of the rest. */
export function readMongoOptions(
  query: string | Iterable<readonly [string, string]> | undefined
): MongoOptionsReading {
  const entries =
    typeof query === 'string' || query === undefined
      ? new URLSearchParams((query ?? '').trim().replace(/\s*[&\n]\s*/g, '&'))
      : query;
  const options: MongoUriOption[] = [];
  const ignored = new Set<string>();
  const seen = new Set<string>();
  for (const [rawName, rawValue] of entries) {
    const name = BY_LOWER_NAME.get(rawName.trim().toLowerCase());
    const value = rawValue.trim();
    if (!name) {
      if (rawName.trim()) ignored.add(rawName.trim());
      continue;
    }
    if (name === 'readPreferenceTags') {
      // An empty one is meaningful: "any member".
      options.push([name, value]);
      continue;
    }
    if (!value || seen.has(name)) continue;
    seen.add(name);
    if (name !== 'compressors') {
      options.push([name, value]);
      continue;
    }
    const kept = withoutSnappy(value);
    if (/\bsnappy\b/i.test(value)) ignored.add('compressors=snappy');
    if (kept) options.push([name, kept]);
  }
  return { options, ignored: [...ignored] };
}

export function writeMongoOptions(options: readonly MongoUriOption[]): string | undefined {
  if (options.length === 0) return undefined;
  return options.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&');
}

export function hasMongoOption(
  options: readonly MongoUriOption[],
  ...names: MongoUriOptionName[]
): boolean {
  return options.some(([name]) => names.includes(name));
}
