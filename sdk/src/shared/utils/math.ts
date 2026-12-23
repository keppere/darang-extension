/** `value` limited to `min..max`. A NaN stays NaN: callers that can receive one check for it first. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
