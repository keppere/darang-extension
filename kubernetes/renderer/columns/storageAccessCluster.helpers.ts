/** Helpers for storage, access control and cluster list columns. */

export function safeString(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return fallback;
}

export function parseK8sCapacity(value: string | number | undefined | null): number {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value === 'number') return isNaN(value) ? 0 : value;

  const str = value.toString().trim();
  if (!str) return 0;

  const match = str.match(/^([0-9.]+)\s*([a-zA-Z]*)$/);
  if (!match) return parseFloat(str) || 0;

  const num = parseFloat(match[1]);
  if (isNaN(num)) return 0;
  const unit = match[2];

  const multipliers: Record<string, number> = {
    Ki: 1024,
    KiB: 1024,
    ki: 1024,
    k: 1000,
    Mi: 1024 ** 2,
    MiB: 1024 ** 2,
    mi: 1024 ** 2,
    M: 1000 ** 2,
    Gi: 1024 ** 3,
    GiB: 1024 ** 3,
    gi: 1024 ** 3,
    G: 1000 ** 3,
    Ti: 1024 ** 4,
    TiB: 1024 ** 4,
    ti: 1024 ** 4,
    T: 1000 ** 4,
    Pi: 1024 ** 5,
    PiB: 1024 ** 5,
    pi: 1024 ** 5,
    P: 1000 ** 5,
    Ei: 1024 ** 6,
    EiB: 1024 ** 6,
    ei: 1024 ** 6,
    E: 1000 ** 6,
    m: 0.001,
    u: 0.000001,
    n: 0.000000001
  };

  const multiplier = multipliers[unit] ?? 1;
  return num * multiplier;
}

export function formatCapacity(bytes: number): string {
  if (!bytes || bytes <= 0 || isNaN(bytes)) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const idx = Math.min(Math.max(0, i), sizes.length - 1);
  return `${parseFloat((bytes / Math.pow(k, idx)).toFixed(1))} ${sizes[idx]}`;
}

export function getNodeRoles(labels?: Record<string, unknown>): string {
  if (!labels || typeof labels !== 'object') return '';
  return Object.keys(labels)
    .filter(k => k.startsWith('node-role.kubernetes.io/'))
    .map(k => k.replace('node-role.kubernetes.io/', ''))
    .join(', ');
}

export function getNodeConditions(conditions?: unknown): string {
  if (!Array.isArray(conditions)) return 'NotReady';
  const ready = conditions.find(
    c => c && typeof c === 'object' && (c as { type?: unknown }).type === 'Ready'
  ) as { type?: string; status?: string; message?: string } | undefined;
  if (!ready) return 'NotReady';
  if (ready.status === 'True') return 'Ready';
  return ready.message || 'NotReady';
}
