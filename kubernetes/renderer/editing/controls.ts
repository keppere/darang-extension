import type { EditControl } from '../overview/types';

/**
 * Sentinel value indicating that a field should be deleted / removed.
 * Produced by parseInput when an input is cleared on a clearable control.
 */
export const REMOVE = Symbol('REMOVE');

export type ParseResult = { ok: true; value: unknown } | { ok: false; message: string };

/**
 * Kubernetes quantity syntax regex:
 * Accepts:
 * - Bare integers and decimals (e.g. `0`, `1.5`, `0.5`, `100`); a negative amount is not a resource quantity
 * - Decimal numbers with exponents (e.g. `1e3`, `1E-3`)
 * - Binary SI suffixes: `Ki`, `Mi`, `Gi`, `Ti`, `Pi`, `Ei` (a capital K only here: Kubernetes writes `k` for kilo)
 * - Decimal SI suffixes: `n`, `u`, `m`, `k`, `M`, `G`, `T`, `P`, `E`
 */
const QUANTITY_RE = /^\+?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+|[numkMGTPE]|[KMGTPE]i)?$/;

/**
 * Parses and validates raw input text against an EditControl descriptor.
 * When `clearable` is true and text is empty, returns `REMOVE`.
 */
export function parseInput(
  control: EditControl,
  text: string,
  opts?: { clearable?: boolean }
): ParseResult {
  const clearable = opts?.clearable ?? false;

  switch (control.type) {
    case 'string': {
      if (clearable && text === '') {
        return { ok: true, value: REMOVE };
      }
      if (!control.multiline && /[\r\n]/.test(text)) {
        return { ok: false, message: 'Newlines are not allowed' };
      }
      return { ok: true, value: text };
    }

    case 'int': {
      const trimmed = text.trim();
      if (trimmed === '') {
        return clearable
          ? { ok: true, value: REMOVE }
          : { ok: false, message: 'Value is required' };
      }
      if (!/^[+-]?\d+$/.test(trimmed)) {
        return { ok: false, message: 'Must be an integer' };
      }
      const n = Number(trimmed);
      if (!Number.isSafeInteger(n)) {
        return { ok: false, message: 'Integer out of range' };
      }
      if (control.min !== undefined && n < control.min) {
        return { ok: false, message: `Must be at least ${control.min}` };
      }
      if (control.max !== undefined && n > control.max) {
        return { ok: false, message: `Must be at most ${control.max}` };
      }
      return { ok: true, value: n };
    }

    case 'bool': {
      const trimmed = text.trim().toLowerCase();
      if (trimmed === '') {
        return clearable
          ? { ok: true, value: REMOVE }
          : { ok: false, message: 'Must be true or false' };
      }
      if (trimmed === 'true') {
        return { ok: true, value: true };
      }
      if (trimmed === 'false') {
        return { ok: true, value: false };
      }
      return { ok: false, message: 'Must be true or false' };
    }

    case 'enum': {
      const trimmed = text.trim();
      if (trimmed === '') {
        if (clearable) return { ok: true, value: REMOVE };
        if (control.options.includes('')) return { ok: true, value: '' };
        return { ok: false, message: `Must be one of: ${control.options.join(', ')}` };
      }
      if (control.options.includes(text)) {
        return { ok: true, value: text };
      }
      if (control.options.includes(trimmed)) {
        return { ok: true, value: trimmed };
      }
      return { ok: false, message: `Must be one of: ${control.options.join(', ')}` };
    }

    case 'quantity': {
      const trimmed = text.trim();
      if (trimmed === '') {
        return clearable
          ? { ok: true, value: REMOVE }
          : { ok: false, message: 'Quantity is required' };
      }
      if (!QUANTITY_RE.test(trimmed)) {
        return { ok: false, message: 'Must be a valid Kubernetes quantity (e.g. 100m, 128Mi, 2)' };
      }
      return { ok: true, value: trimmed };
    }

    case 'duration': {
      const trimmed = text.trim();
      if (trimmed === '') {
        return clearable
          ? { ok: true, value: REMOVE }
          : { ok: false, message: 'Duration is required' };
      }
      const match = trimmed.match(/^(\d+)s?$/);
      if (!match) {
        return { ok: false, message: 'Must be non-negative integer seconds (e.g. 30 or 30s)' };
      }
      const n = Number(match[1]);
      if (!Number.isSafeInteger(n)) {
        return { ok: false, message: 'Duration out of range' };
      }
      return { ok: true, value: n };
    }

    case 'intOrPercent': {
      const trimmed = text.trim();
      if (trimmed === '') {
        return clearable
          ? { ok: true, value: REMOVE }
          : { ok: false, message: 'Value is required' };
      }
      if (/^\d+$/.test(trimmed)) {
        const n = Number(trimmed);
        if (!Number.isSafeInteger(n)) {
          return { ok: false, message: 'Integer out of range' };
        }
        return { ok: true, value: n };
      }
      if (/^\d+%$/.test(trimmed)) {
        return { ok: true, value: trimmed };
      }
      return { ok: false, message: 'Must be an integer or percentage (e.g. 25%)' };
    }

    case 'intOrString': {
      const trimmed = text.trim();
      if (trimmed === '') {
        return clearable
          ? { ok: true, value: REMOVE }
          : { ok: false, message: 'Value is required' };
      }
      if (/^\d+$/.test(trimmed)) {
        const n = Number(trimmed);
        if (!Number.isSafeInteger(n)) return { ok: false, message: 'Integer out of range' };
        return { ok: true, value: n };
      }
      if (/\s/.test(trimmed)) return { ok: false, message: 'A name has no spaces' };
      return { ok: true, value: trimmed };
    }

    case 'stringList': {
      const items = text
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);
      if (items.length === 0) {
        return clearable ? { ok: true, value: REMOVE } : { ok: true, value: [] };
      }
      return { ok: true, value: items };
    }
  }
}

/**
 * Formats a value into its canonical text representation for an input control.
 * Inverse of parseInput: `parseInput(control, formatInput(control, v))` round-trips to `v`.
 */
export function formatInput(control: EditControl, value: unknown): string {
  if (value === undefined || value === null || value === REMOVE) {
    return '';
  }
  switch (control.type) {
    case 'string':
      return typeof value === 'string' ? value : String(value);
    case 'int':
      return String(value);
    case 'bool':
      return value === true ? 'true' : value === false ? 'false' : '';
    case 'enum':
      return String(value);
    case 'quantity':
      return String(value);
    case 'duration':
      return String(value);
    case 'intOrPercent':
    case 'intOrString':
      return String(value);
    case 'stringList':
      return Array.isArray(value) ? value.map(String).join('\n') : '';
    default:
      return String(value);
  }
}
