const DECIMAL = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d{1,6}))?$/;
/** Beyond this, writing a number out would take more memory than the comparison is worth. */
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

/**
 * Below 0, 0 or above 0, as `a` is less than, equal to or greater than `b`. Every digit counts: as JavaScript numbers,
 * two ids of 17 digits can be the same. `undefined` when one of them is no number, or they are too far apart to write out.
 */
export function compareDecimals(a: string, b: string): number | undefined {
  const [left, right] = [readDecimal(a), readDecimal(b)];
  if (!left || !right) return undefined;
  const lowest = Math.min(left.exponent, right.exponent);
  if (Math.max(left.exponent, right.exponent) - lowest > MAX_DIGITS) return undefined;
  const scaled = ({ digits, exponent }: Decimal): bigint =>
    digits * 10n ** BigInt(exponent - lowest);
  const difference = scaled(left) - scaled(right);
  if (difference === 0n) return 0;
  return difference < 0n ? -1 : 1;
}
