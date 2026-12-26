import type { SecretValue } from '@ext/http/shared/environment';
import { parseTemplate } from '@ext/http/shared/variables';
import { UNSAFE_KEYS } from './bounds';

/** Converts an arbitrary label (header name, query key, etc.) to a safe variable identifier. */
export function toVariableName(raw: string, fallback = 'secret'): string {
  const parts = raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (parts.length === 0) return fallback;
  const camel = parts
    .map((part, index) => {
      const lower = part.toLowerCase();
      return index === 0 ? lower : lower[0].toUpperCase() + lower.slice(1);
    })
    .join('');
  // Leading digits, `$` (built-ins) and prototype keys are prefixed so names stay safe identifiers.
  const safe = /^[A-Za-z_]/.test(camel) ? camel : `secret_${camel}`;
  const guarded = UNSAFE_KEYS.has(safe) ? `secret_${safe}` : safe;
  return guarded.slice(0, 64);
}

/** Keeps an existing variable name when safe, falling back to `toVariableName` for unsafe names. */
export function sanitizeDirectName(raw: string): string {
  const trimmed = raw.trim().replace(/[{} \t\r\n]/g, '');
  if (
    trimmed === '' ||
    trimmed.startsWith('$') ||
    /^[0-9]/.test(trimmed) ||
    UNSAFE_KEYS.has(trimmed)
  ) {
    return toVariableName(raw);
  }
  return trimmed.slice(0, 100);
}

export const secretRef = (name: string): string => `{{${name}}}`;

/** Allocates unique secret names in amortized O(1) time per base name, reusing names for equal values. */
export class SecretAllocator {
  private readonly reserved: Set<string>;
  private readonly byName = new Map<string, string>();
  private readonly byValue = new Map<string, string>();
  private readonly nextSuffix = new Map<string, number>();
  readonly secrets: SecretValue[] = [];

  constructor(reservedNames: Iterable<string>) {
    this.reserved = new Set(reservedNames);
  }

  allocate(preferredName: string, value: string, preserveRawName = false): string {
    const existing = this.byValue.get(value);
    if (existing !== undefined) return existing;

    const base = preserveRawName
      ? sanitizeDirectName(preferredName)
      : toVariableName(preferredName);
    let candidate = base;
    if (
      this.reserved.has(candidate) ||
      (this.byName.has(candidate) && this.byName.get(candidate) !== value)
    ) {
      let suffix = this.nextSuffix.get(base) ?? 2;
      candidate = `${base}_${suffix}`;
      while (
        this.reserved.has(candidate) ||
        (this.byName.has(candidate) && this.byName.get(candidate) !== value)
      ) {
        suffix++;
        candidate = `${base}_${suffix}`;
      }
      this.nextSuffix.set(base, suffix + 1);
    }
    this.byName.set(candidate, value);
    this.byValue.set(value, candidate);
    this.secrets.push({ name: candidate, value });
    return candidate;
  }
}

/**
 * Replaces each non-blank literal stretch in `template` with its own secret reference while keeping
 * existing `{{variable}}` references untouched, because secrets are never expanded for variables.
 */
export function replaceLiteralStretches(
  template: string,
  preferredName: string,
  allocator: SecretAllocator,
  decodeStretch?: (literal: string) => string,
  preserveRawName = false
): string {
  return parseTemplate(template)
    .map(part => {
      if (part.kind === 'variable') return secretRef(part.name);
      if (part.text.trim() === '') return part.text;
      const secretValue = decodeStretch ? decodeStretch(part.text) : part.text;
      return secretRef(allocator.allocate(preferredName, secretValue, preserveRawName));
    })
    .join('');
}
