export const MAX_OPENAPI_SERVERS = 50;
export const MAX_SERVER_URL_LENGTH = 8_192;
export const MAX_YAML_BYTES = 5 * 1024 * 1024;
export const MAX_REQUIREMENT_SCHEMES = 20;
/** Parameters and headers: of one request, and of all requests of a document. */
export const MAX_REQUEST_FIELDS = 500;
export const MAX_DOC_FIELDS = 200_000;
export const MAX_DOC_BODY_BYTES = 5 * 1024 * 1024;
export const MAX_DOC_BODY_VALUES = 100_000;
export const MAX_DOC_BODY_PROPERTIES = 200_000;

/**
 * Cuts `text` to at most `maxBytes` UTF-8 bytes without splitting a UTF-16 surrogate pair.
 * Runs in O(maxBytes) without allocating intermediate buffers.
 */
export function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return '';
  if (text.length * 3 <= maxBytes) return text;
  let bytes = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    let step = 1;
    let charBytes: number;
    if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        charBytes = 4;
        step = 2;
      } else {
        // Unpaired high surrogate encodes as U+FFFD (3 UTF-8 bytes).
        charBytes = 3;
      }
    } else {
      charBytes = 3;
    }
    if (bytes + charBytes > maxBytes) break;
    bytes += charBytes;
    i += step;
  }
  return i === text.length ? text : text.slice(0, i);
}

/**
 * Bounds `text` to `maxBytes` UTF-8 bytes before neutralizing `{{` runs so huge inputs never
 * allocate oversized intermediate strings, then re-bounds if neutralization added spaces.
 */
export function truncateNeutralizedUtf8(
  text: string,
  maxBytes: number,
  neutralize: (input: string) => string
): string {
  if (maxBytes <= 0 || text.length === 0) return '';
  const preBounded = truncateUtf8(text, maxBytes);
  const neutralized = neutralize(preBounded);
  return neutralized === preBounded ? preBounded : truncateUtf8(neutralized, maxBytes);
}

export interface OpenApiDocBodyBudget {
  bytes: number;
  values: number;
  properties: number;
  bodiesLeftEmpty: number;
  exhausted: boolean;
}

export interface CachedJsonBody {
  text: string;
  bytes: number;
}

export interface OpenApiSchemaCache {
  composite: Map<object, Record<string, unknown>>;
  json: Map<object, CachedJsonBody>;
}

export function createDocBodyBudget(): OpenApiDocBodyBudget {
  return {
    bytes: 0,
    values: 0,
    properties: 0,
    bodiesLeftEmpty: 0,
    exhausted: false
  };
}

export function isDocBodyBudgetExhausted(budget: OpenApiDocBodyBudget): boolean {
  if (
    budget.exhausted ||
    budget.bytes >= MAX_DOC_BODY_BYTES ||
    budget.values >= MAX_DOC_BODY_VALUES ||
    budget.properties >= MAX_DOC_BODY_PROPERTIES
  ) {
    budget.exhausted = true;
    return true;
  }
  return false;
}

export function createSchemaCache(): OpenApiSchemaCache {
  return {
    composite: new Map(),
    json: new Map()
  };
}

/** Allocates unique names in amortized O(1) time per base name by remembering the next suffix. */
export class UniqueNameAllocator {
  private readonly used: Set<string>;
  private readonly nextSuffix = new Map<string, number>();
  private readonly format: (base: string, suffix: number) => string;

  constructor(
    reserved: Iterable<string> = [],
    format: (base: string, suffix: number) => string = (base, suffix) => `${base}_${suffix}`
  ) {
    this.used = new Set(reserved);
    this.format = format;
  }

  values(): ReadonlySet<string> {
    return this.used;
  }

  allocate(base: string): string {
    if (!this.used.has(base)) {
      this.used.add(base);
      return base;
    }
    let suffix = this.nextSuffix.get(base) ?? 2;
    let candidate = this.format(base, suffix);
    while (this.used.has(candidate)) {
      suffix++;
      candidate = this.format(base, suffix);
    }
    this.nextSuffix.set(base, suffix + 1);
    this.used.add(candidate);
    return candidate;
  }
}
