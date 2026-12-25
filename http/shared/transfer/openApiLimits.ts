export const MAX_OPENAPI_SERVERS = 50;
/** Parameters and headers: of one request, and of all requests of a document. */
export const MAX_REQUEST_FIELDS = 500;
export const MAX_DOC_FIELDS = 200_000;
export const MAX_DOC_BODY_BYTES = 5 * 1024 * 1024;
export const MAX_DOC_BODY_VALUES = 100_000;
export const MAX_DOC_BODY_PROPERTIES = 200_000;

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
