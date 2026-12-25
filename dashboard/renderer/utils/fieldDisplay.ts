import type {
  DashboardWidgetOptions,
  ThresholdConfig,
  ThresholdStep,
  ValueMapping
} from '@shared/types/query.types';

/**
 * How a widget turns raw values into what it shows: reducing rows to one number, value mappings and threshold steps
 * (the standard options). Pure functions, shared by the renderers and the chart builders.
 */

export type ReduceCalc = NonNullable<DashboardWidgetOptions['valueCalc']>;

export const REDUCE_CALC_OPTIONS: { value: ReduceCalc; label: string }[] = [
  { value: 'last', label: 'Last' },
  { value: 'first', label: 'First' },
  { value: 'mean', label: 'Mean' },
  { value: 'min', label: 'Min' },
  { value: 'max', label: 'Max' },
  { value: 'sum', label: 'Total' },
  { value: 'count', label: 'Count' }
];

/** A cell as a number, or null when it is empty or not numeric (a gap, never a zero). */
export function toNumberOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** The numeric values of one column, skipping empty and non-numeric cells. */
export function columnNumbers(rows: readonly Record<string, unknown>[], column: string): number[] {
  const out: number[] = [];
  for (const r of rows) {
    const n = toNumberOrNull(r[column]);
    if (n !== null) out.push(n);
  }
  return out;
}

/** Reduces a list of numbers to one; null when there is nothing to reduce (count is 0 then). */
export function reduceValues(values: readonly number[], calc: ReduceCalc = 'last'): number | null {
  if (calc === 'count') return values.length;
  if (values.length === 0) return null;
  switch (calc) {
    case 'first':
      return values[0];
    case 'mean':
      return values.reduce((a, v) => a + v, 0) / values.length;
    case 'min':
      return values.reduce((a, v) => (v < a ? v : a), values[0]);
    case 'max':
      return values.reduce((a, v) => (v > a ? v : a), values[0]);
    case 'sum':
      return values.reduce((a, v) => a + v, 0);
    case 'last':
    default:
      return values[values.length - 1];
  }
}

export interface MappedValue {
  /** Display text, when the mapping gives one. */
  text?: string;
  /** Color, when the mapping gives one. */
  color?: string;
}

function matchesSpecial(raw: unknown, match: ValueMapping['match']): boolean {
  switch (match) {
    case 'null':
      return raw === null || raw === undefined;
    case 'nan':
      return typeof raw === 'number' && Number.isNaN(raw);
    case 'empty':
      return raw === '' || (typeof raw === 'string' && raw.trim() === '');
    case 'true':
      return raw === true || raw === 1 || String(raw).toLowerCase() === 'true';
    case 'false':
      return raw === false || raw === 0 || String(raw).toLowerCase() === 'false';
    default:
      return false;
  }
}

/** Compiled patterns of `regex` mappings; a pattern that does not compile never matches. */
const regexCache = new Map<string, RegExp | null>();

function compiled(pattern: string): RegExp | null {
  if (!regexCache.has(pattern)) {
    let re: RegExp | null = null;
    try {
      re = new RegExp(pattern);
    } catch {
      re = null;
    }
    if (regexCache.size > 200) regexCache.clear();
    regexCache.set(pattern, re);
  }
  return regexCache.get(pattern) ?? null;
}

function mappingMatches(raw: unknown, m: ValueMapping): boolean {
  switch (m.type) {
    case 'value':
      return m.value !== undefined && raw !== null && raw !== undefined && String(raw) === m.value;
    case 'range': {
      const n = toNumberOrNull(raw);
      if (n === null) return false;
      if (m.from === undefined && m.to === undefined) return false;
      if (m.from !== undefined && n < m.from) return false;
      if (m.to !== undefined && n > m.to) return false;
      return true;
    }
    case 'regex': {
      if (!m.pattern || raw === null || raw === undefined) return false;
      return compiled(m.pattern)?.test(String(raw)) ?? false;
    }
    case 'special':
      return matchesSpecial(raw, m.match);
    default:
      return false;
  }
}

/** The first mapping that matches the value, as text and color; null when none matches. */
export function applyValueMappings(
  raw: unknown,
  mappings: readonly ValueMapping[] | undefined
): MappedValue | null {
  if (!mappings || mappings.length === 0) return null;
  for (const m of mappings) {
    if (!mappingMatches(raw, m)) continue;
    const out: MappedValue = {};
    if (m.text !== undefined && m.text !== '') out.text = m.text;
    if (m.color) out.color = m.color;
    return out;
  }
  return null;
}

/** Steps in ascending order, the base step (null value) first. */
export function sortedThresholdSteps(steps: readonly ThresholdStep[] | undefined): ThresholdStep[] {
  return [...(steps ?? [])].sort((a, b) => {
    const vA = a.value === null ? -Infinity : a.value;
    const vB = b.value === null ? -Infinity : b.value;
    return vA - vB;
  });
}

/** A step's value on the data scale: percentage steps are placed between min and max. */
export function thresholdStepValue(
  value: number,
  mode: ThresholdConfig['mode'] | undefined,
  min: number,
  max: number
): number {
  return mode === 'percentage' ? min + ((max - min) * value) / 100 : value;
}

/** The color of the step a value falls in; undefined when there are no steps. */
export function thresholdColorFor(
  value: number,
  thresholds: ThresholdConfig | undefined,
  min = 0,
  max = 100
): string | undefined {
  const steps = sortedThresholdSteps(thresholds?.steps);
  if (steps.length === 0) return undefined;
  let color = steps[0].color;
  for (const step of steps) {
    if (step.value === null) {
      color = step.color;
      continue;
    }
    if (value >= thresholdStepValue(step.value, thresholds?.mode, min, max)) color = step.color;
  }
  return color;
}

type MarkAxis = 'xAxis' | 'yAxis';

export interface ThresholdMarks {
  markLine?: {
    silent: boolean;
    symbol: 'none';
    label: { show: boolean };
    data: { [axis: string]: number | { color: string; type: string; width: number } }[];
  };
  markArea?: { silent: boolean; data: [Record<string, unknown>, Record<string, unknown>][] };
}

/**
 * Lines and/or filled regions for the threshold steps on an axis chart ("Show thresholds"). `range` is the
 * value axis' extent (the data's, or the user's bounds); regions are clipped to it.
 */
export function thresholdMarks(
  thresholds: ThresholdConfig | undefined,
  style: DashboardWidgetOptions['thresholdsStyle'],
  axis: MarkAxis,
  range: { min: number; max: number }
): ThresholdMarks {
  if (!style || style === 'off') return {};
  const steps = sortedThresholdSteps(thresholds?.steps);
  if (steps.length === 0) return {};
  const { min, max } = range;
  const placed = steps.map(s => ({
    color: s.color,
    value: s.value === null ? null : thresholdStepValue(s.value, thresholds?.mode, min, max)
  }));

  const out: ThresholdMarks = {};
  const wantsLines = style === 'line' || style === 'dashed' || style === 'line+area';
  const wantsArea = style === 'area' || style === 'line+area';

  if (wantsLines) {
    const data = placed
      .filter((s): s is { color: string; value: number } => s.value !== null)
      .map(s => ({
        [axis]: s.value,
        lineStyle: { color: s.color, type: style === 'dashed' ? 'dashed' : 'solid', width: 1.5 }
      }));
    if (data.length > 0) {
      out.markLine = { silent: true, symbol: 'none', label: { show: false }, data };
    }
  }

  if (wantsArea && Number.isFinite(min) && Number.isFinite(max) && max > min) {
    const data: [Record<string, unknown>, Record<string, unknown>][] = [];
    placed.forEach((s, i) => {
      const lower = Math.max(min, s.value ?? -Infinity);
      const next = placed[i + 1];
      const upper = Math.min(max, next?.value ?? Infinity);
      if (!(upper > lower)) return;
      data.push([
        { [axis]: lower, itemStyle: { color: s.color, opacity: 0.12 } },
        { [axis]: upper }
      ]);
    });
    if (data.length > 0) out.markArea = { silent: true, data };
  }
  return out;
}

/** The extent of the numbers in some columns, widened by explicit bounds; null when there are none. */
export function valueExtent(
  rows: readonly Record<string, unknown>[],
  columns: readonly string[],
  bounds?: { min?: number; max?: number }
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const col of columns) {
    for (const n of columnNumbers(rows, col)) {
      if (n < min) min = n;
      if (n > max) max = n;
    }
  }
  if (bounds?.min !== undefined) min = bounds.min;
  if (bounds?.max !== undefined) max = bounds.max;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return { min, max };
}

/**
 * The extent of stacked columns: per row, the positive values add up toward the top and the negative ones toward the
 * bottom, as a stacked chart draws them. Widened by explicit bounds; null when there are no numbers.
 */
export function stackedExtent(
  rows: readonly Record<string, unknown>[],
  columns: readonly string[],
  bounds?: { min?: number; max?: number }
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const r of rows) {
    let up = 0;
    let down = 0;
    let any = false;
    for (const col of columns) {
      const n = toNumberOrNull(r[col]);
      if (n === null) continue;
      any = true;
      if (n >= 0) up += n;
      else down += n;
    }
    if (!any) continue;
    if (down < min) min = down;
    if (up > max) max = up;
  }
  if (bounds?.min !== undefined) min = bounds.min;
  if (bounds?.max !== undefined) max = bounds.max;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return { min, max };
}
