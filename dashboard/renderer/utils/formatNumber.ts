import { formatValue } from './dashboard';

/** A number with a fixed count of decimals, grouped like every other number the charts write. */
export function formatFixed(value: number, decimals: number): string {
  return value.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

/** A chart's number: with its unit, with the chosen decimals, or as it is when neither is set. */
export function formatNumber(
  value: number,
  unit: string | undefined,
  decimals: number | undefined
): string {
  if (unit && unit !== 'none') return formatValue(value, unit, decimals);
  return decimals === undefined ? value.toLocaleString() : formatFixed(value, decimals);
}

export function rowCountText(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? 'row' : 'rows'}`;
}
