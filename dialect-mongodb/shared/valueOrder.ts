// ──────────────────────────────────────────────
// valueOrder.ts: the order of values as the server sorts them, for rows that are sorted here. Strings compare by code point,
// as they do without a collation.
// ──────────────────────────────────────────────

import type { MongoValue, MongoValueKind } from './mongoValue';

/** Types that compare with each other share a rank. */
const RANKS: Readonly<Record<MongoValueKind, number>> = {
  minKey: 0,
  undefined: 1,
  null: 2,
  int: 3,
  long: 3,
  double: 3,
  decimal: 3,
  symbol: 4,
  string: 4,
  object: 5,
  array: 6,
  binary: 7,
  objectId: 8,
  bool: 9,
  date: 10,
  timestamp: 11,
  regex: 12,
  dbPointer: 13,
  code: 14,
  maxKey: 15
};

const NOTHING: MongoValue = { kind: 'null' };

/** A missing value sorts like null. */
export function compareMongoValues(
  left: MongoValue = NOTHING,
  right: MongoValue = NOTHING
): number {
  const byType = RANKS[left.kind] - RANKS[right.kind];
  if (byType !== 0) return byType;
  if (left.kind === 'object' && right.kind === 'object') {
    return compareLists(left.entries, right.entries, ([leftKey, a], [rightKey, b]) => {
      const byValueType = RANKS[a.kind] - RANKS[b.kind];
      return byValueType || compareTexts(leftKey, rightKey) || compareMongoValues(a, b);
    });
  }
  if (left.kind === 'array' && right.kind === 'array') {
    return compareLists(left.items, right.items, compareMongoValues);
  }
  if (left.kind === 'date' && right.kind === 'date') return compareWhole(left.ms, right.ms);
  return compareScalars(left, right);
}

function compareLists<T>(
  left: readonly T[],
  right: readonly T[],
  compare: (a: T, b: T) => number
): number {
  for (let at = 0; at < Math.min(left.length, right.length); at++) {
    const order = compare(left[at], right[at]);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

function compareTexts(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareWhole(left: string, right: string): number {
  const difference = BigInt(left) - BigInt(right);
  return difference === 0n ? 0 : difference < 0n ? -1 : 1;
}

const WHOLE_RE = /^-?\d+$/;

function compareScalars(left: MongoValue, right: MongoValue): number {
  switch (left.kind) {
    case 'int':
    case 'long':
    case 'double':
    case 'decimal': {
      if (!('text' in right)) return 0;
      if (WHOLE_RE.test(left.text) && WHOLE_RE.test(right.text)) {
        return compareWhole(left.text, right.text);
      }
      const [a, b] = [Number(left.text), Number(right.text)];
      // NaN is less than every number.
      if (Number.isNaN(a) || Number.isNaN(b))
        return Number(Number.isNaN(b)) - Number(Number.isNaN(a));
      return a === b ? 0 : a < b ? -1 : 1;
    }
    case 'bool':
      return right.kind === 'bool' ? Number(left.value) - Number(right.value) : 0;
    default:
      return compareTexts(scalarText(left), scalarText(right));
  }
}

function scalarText(value: MongoValue): string {
  switch (value.kind) {
    case 'string':
    case 'symbol':
      return value.value;
    case 'objectId':
      return value.hex;
    case 'timestamp':
      return `${String(value.seconds).padStart(10, '0')}.${String(value.increment).padStart(10, '0')}`;
    default:
      return JSON.stringify(value);
  }
}
