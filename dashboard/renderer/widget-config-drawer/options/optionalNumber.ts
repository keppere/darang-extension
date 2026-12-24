/**
 * A number field that may be left empty: '' (or text that is not a number) is undefined, so the option falls back to its
 * default. Unlike `parseFloat(x) || fallback`, it can hold 0 and can be cleared.
 */
export function optionalNumber(text: string): number | undefined {
  if (text.trim() === '') return undefined;
  const n = parseFloat(text);
  return isNaN(n) ? undefined : n;
}
