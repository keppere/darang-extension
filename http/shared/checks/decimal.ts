const DECIMAL = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d{1,6}))?$/;
/** A longer number takes more time than the comparison is worth. */
const MAX_DIGITS = 2000;

interface Decimal {
  digits: bigint;
  /** The digits stand for `digits × 10^exponent`. */
  exponent: number;
}

function readDecimal(text: string): Decimal | undefined {
  const match = DECIMAL.exec(text.trim());
  if (!match) return undefined;
  const [, sign, whole, fraction = '', power = '0'] = match;
  if (whole.length + fraction.length > MAX_DIGITS) return undefined;
  const digits = BigInt(whole + fraction);
  return { digits: sign === '-' ? -digits : digits, exponent: Number(power) - fraction.length };
}

/** Whether a text is a number that can be compared. */
export const isDecimal = (text: string): boolean => readDecimal(text) !== undefined;

/** Where its first digit stands: 3 for `100`, 0 for `0.1`. */
const magnitudeOf = ({ digits, exponent }: Decimal): number =>
  String(digits < 0n ? -digits : digits).length + exponent;

const signOf = ({ digits }: Decimal): number => (digits === 0n ? 0 : digits < 0n ? -1 : 1);

/**
 * Below 0, 0 or above 0, as `a` is less than, equal to or greater than `b`. Every digit counts: as JavaScript numbers,
 * two ids of 17 digits can be the same. `undefined` when one of them is no number, or too long.
 */
export function compareDecimals(a: string, b: string): number | undefined {
  const [left, right] = [readDecimal(a), readDecimal(b)];
  if (!left || !right) return undefined;
  const sign = signOf(left);
  if (sign !== signOf(right)) return Math.sign(sign - signOf(right));
  if (sign === 0) return 0;
  // Told apart without writing them out, which for `1e999999` would take a million digits.
  const magnitudes = magnitudeOf(left) - magnitudeOf(right);
  if (magnitudes !== 0) return Math.sign(magnitudes) * sign;
  const lowest = Math.min(left.exponent, right.exponent);
  const scaled = ({ digits, exponent }: Decimal): bigint =>
    digits * 10n ** BigInt(exponent - lowest);
  const difference = scaled(left) - scaled(right);
  if (difference === 0n) return 0;
  return difference < 0n ? -1 : 1;
}
