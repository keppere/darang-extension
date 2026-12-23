// Kubernetes quantities ("250m", "128974848", "129e6", "129M", "123Mi", "1500000n") as plain numbers.

const SUFFIX: Record<string, number> = {
  n: 1e-9,
  u: 1e-6,
  m: 1e-3,
  '': 1,
  k: 1e3,
  K: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  P: 1e15,
  E: 1e18,
  Ki: 2 ** 10,
  Mi: 2 ** 20,
  Gi: 2 ** 30,
  Ti: 2 ** 40,
  Pi: 2 ** 50,
  Ei: 2 ** 60
};

/** The value in base units (cores, bytes), or NaN for text that is not a quantity. */
export function parseQuantity(text: unknown): number {
  if (typeof text === 'number') return text;
  if (typeof text !== 'string') return NaN;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:[eE]([+-]?\d+))?([A-Za-z]*)$/.exec(text.trim());
  if (!m) return NaN;
  const [, number, exponent, suffix] = m;
  // "1e3" is an exponent; "1E" is the exa suffix: the regex reads an exponent only when digits follow.
  if (exponent !== undefined && suffix) return NaN;
  const factor = SUFFIX[suffix];
  if (factor === undefined) return NaN;
  return Number(number) * (exponent !== undefined ? 10 ** Number(exponent) : 1) * factor;
}

/** Whole millicores of a CPU quantity (`0.25` and `250m` are both 250). */
export const cpuMilli = (text: unknown): number => Math.round(parseQuantity(text) * 1000);

/** Whole bytes of a memory quantity. */
export const memoryBytes = (text: unknown): number => Math.round(parseQuantity(text));

/** `250m`, `1.5` — what `kubectl top` prints for CPU. */
export function formatCpu(milli: number): string {
  if (!Number.isFinite(milli)) return '–';
  return milli >= 1000
    ? `${(milli / 1000).toFixed(milli % 1000 === 0 ? 0 : 2)}`
    : `${Math.round(milli)}m`;
}

/** `128Mi`, `1.5Gi` — binary units, as `kubectl top` prints memory. */
export function formatMemory(bytes: number): string {
  if (!Number.isFinite(bytes)) return '–';
  const units = ['B', 'Ki', 'Mi', 'Gi', 'Ti', 'Pi'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  let shown = value >= 100 || unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  // 1023.6Ki is 1Mi to the eye, not 1024Ki.
  if (shown >= 1024 && unit < units.length - 1) {
    shown = 1;
    unit++;
  }
  return `${shown}${units[unit]}`;
}
