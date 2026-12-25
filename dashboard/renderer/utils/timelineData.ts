import type { DashboardWidgetOptions, FieldConfig } from '@shared/types/query.types';
import { applyValueMappings, thresholdColorFor, toNumberOrNull } from './fieldDisplay';

/**
 * Data for the state timeline and status history widgets: lanes (one per value column, or one per name in long data),
 * positions along the time axis, and the text and color of each value after value mappings and thresholds. Pure: the
 * caller supplies number formatting and the palette.
 */

export type TimelineAxisKind = 'time' | 'value' | 'category';

export interface TimelineCell {
  /** Lane index (row of the chart). */
  lane: number;
  /** Start position on the time axis (ms for time, the number for value, the index for category). */
  start: number;
  /** End position (state timeline); the next value's start, or one typical step after the last one. */
  end: number;
  /** Column index among the distinct positions (status history). */
  column: number;
  raw: unknown;
  text: string;
  color: string;
}

export interface TimelineData {
  lanes: string[];
  axis: TimelineAxisKind;
  /** Distinct positions, ascending. */
  positions: number[];
  /** Label of each position (category axis and status history columns). */
  positionLabels: string[];
  cells: TimelineCell[];
  /**
   * The distinct value texts in order of first appearance, with their colors (for the legend); empty when there are more
   * than {@link MAX_LEGEND_VALUES}, since a legend that long explains nothing and costs a series per entry.
   */
  legend: { text: string; color: string }[];
}

/** The most distinct values a timeline lists in its legend. */
export const MAX_LEGEND_VALUES = 20;

export interface TimelineInput {
  rows: readonly Record<string, unknown>[];
  fieldNames: readonly string[];
  xAxisColumn?: string;
  yAxisColumns?: readonly string[];
  valueColumn?: string;
  options?: DashboardWidgetOptions;
  fieldConfig?: FieldConfig;
  /** Text of a raw value that no mapping renames (numbers formatted with the unit). */
  formatValue: (raw: unknown) => string;
  /** Palette color of the n-th distinct value text (an explicit series color for that text wins). */
  paletteColor: (text: string, index: number) => string;
  /** Label of a position on a category axis or status history column. */
  formatPosition: (raw: unknown) => string;
}

const DATE_LIKE = /^\d{4}-\d{2}-\d{2}/;

function asTime(raw: unknown): number | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.getTime();
  if (typeof raw === 'string' && DATE_LIKE.test(raw.trim())) {
    const t = Date.parse(raw);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Which columns hold the values, and which (if any) names the lane of each row. */
export function timelineColumns(
  input: Pick<
    TimelineInput,
    'fieldNames' | 'xAxisColumn' | 'yAxisColumns' | 'valueColumn' | 'options'
  >
): { xCol: string; groupCol: string | null; valueCols: string[] } {
  const { fieldNames } = input;
  const xCol =
    input.xAxisColumn && fieldNames.includes(input.xAxisColumn)
      ? input.xAxisColumn
      : (fieldNames[0] ?? '');
  const group = input.options?.timelineGroupColumn;
  const groupCol = group && fieldNames.includes(group) && group !== xCol ? group : null;
  const picked = (input.yAxisColumns ?? []).filter(
    c => fieldNames.includes(c) && c !== xCol && c !== groupCol
  );
  const fallback =
    input.valueColumn && fieldNames.includes(input.valueColumn) && input.valueColumn !== xCol
      ? input.valueColumn
      : fieldNames.find(n => n !== xCol && n !== groupCol);
  if (groupCol) {
    // Long data: one value column, the lane comes from the group column.
    const valueCol = picked[0] ?? fallback;
    return { xCol, groupCol, valueCols: valueCol ? [valueCol] : [] };
  }
  return { xCol, groupCol, valueCols: picked.length > 0 ? picked : fallback ? [fallback] : [] };
}

export function buildTimelineData(input: TimelineInput, mode: 'state' | 'status'): TimelineData {
  const { rows, options, fieldConfig } = input;
  const { xCol, groupCol, valueCols } = timelineColumns(input);
  const mappings = fieldConfig?.mappings;

  // ── Positions along the time axis ──
  const xs = rows.map(r => r[xCol]);
  const present = xs.filter(v => v !== null && v !== undefined && v !== '');
  let axis: TimelineAxisKind;
  let positionOf: (raw: unknown) => number | null;
  const categoryIndex = new Map<string, number>();
  if (present.length > 0 && present.every(v => asTime(v) !== null)) {
    axis = 'time';
    positionOf = asTime;
  } else if (present.length > 0 && present.every(v => toNumberOrNull(v) !== null)) {
    axis = 'value';
    positionOf = toNumberOrNull;
  } else {
    axis = 'category';
    positionOf = raw => {
      if (raw === null || raw === undefined || raw === '') return null;
      const key = input.formatPosition(raw);
      if (!categoryIndex.has(key)) categoryIndex.set(key, categoryIndex.size);
      return categoryIndex.get(key) ?? null;
    };
  }

  // ── Entries per lane ──
  const lanes: string[] = groupCol ? [] : [...valueCols];
  const laneIndex = new Map<string, number>(lanes.map((l, i) => [l, i]));
  const entries: { lane: number; pos: number; raw: unknown }[] = [];
  const positionLabel = new Map<number, string>();
  for (const r of rows) {
    const pos = positionOf(r[xCol]);
    if (pos === null) continue;
    if (!positionLabel.has(pos)) positionLabel.set(pos, input.formatPosition(r[xCol]));
    if (groupCol) {
      const name = r[groupCol] === null || r[groupCol] === undefined ? '' : String(r[groupCol]);
      if (!laneIndex.has(name)) {
        laneIndex.set(name, lanes.length);
        lanes.push(name);
      }
      if (valueCols[0]) entries.push({ lane: laneIndex.get(name) ?? 0, pos, raw: r[valueCols[0]] });
    } else {
      valueCols.forEach((col, lane) => entries.push({ lane, pos, raw: r[col] }));
    }
  }

  const positions = Array.from(new Set(entries.map(e => e.pos))).sort((a, b) => a - b);
  const columnOf = new Map(positions.map((p, i) => [p, i]));
  const gaps = positions.slice(1).map((p, i) => p - positions[i]);
  const step = median(gaps) || (axis === 'time' ? 60_000 : 1);

  // ── Text and color of each value ──
  // A loop, not Math.min(...numbers), which overflows the call stack on a large result.
  let lowest = Infinity;
  let highest = -Infinity;
  for (const e of entries) {
    const n = toNumberOrNull(e.raw);
    if (n === null) continue;
    if (n < lowest) lowest = n;
    if (n > highest) highest = n;
  }
  const min = fieldConfig?.min ?? (Number.isFinite(lowest) ? lowest : 0);
  const max = fieldConfig?.max ?? (Number.isFinite(highest) ? highest : 100);
  const byThresholds = options?.timelineColorMode === 'thresholds';
  const textOrder = new Map<string, number>();
  const legendColors = new Map<string, string>();

  const describe = (raw: unknown): { text: string; color: string } | null => {
    const mapped = applyValueMappings(raw, mappings);
    if ((raw === null || raw === undefined) && !mapped) return null;
    const text = mapped?.text ?? input.formatValue(raw);
    if (!textOrder.has(text)) textOrder.set(text, textOrder.size);
    const n = toNumberOrNull(raw);
    const color =
      mapped?.color ??
      (byThresholds && n !== null
        ? thresholdColorFor(n, fieldConfig?.thresholds, min, max)
        : undefined) ??
      input.paletteColor(text, textOrder.get(text) ?? 0);
    if (!legendColors.has(text) && legendColors.size <= MAX_LEGEND_VALUES) {
      legendColors.set(text, color);
    }
    return { text, color };
  };

  const cells: TimelineCell[] = [];
  const merge = mode === 'state' && options?.timelineMergeValues !== false;
  const byLane: (typeof entries)[] = lanes.map(() => []);
  for (const e of entries) byLane[e.lane]?.push(e);
  for (let lane = 0; lane < lanes.length; lane++) {
    const laneEntries = byLane[lane].sort((a, b) => a.pos - b.pos);
    laneEntries.forEach((e, i) => {
      const shown = describe(e.raw);
      if (!shown) return;
      const next = laneEntries[i + 1];
      const end = next ? next.pos : e.pos + step;
      const prev = cells[cells.length - 1];
      if (
        merge &&
        prev &&
        prev.lane === lane &&
        prev.end === e.pos &&
        prev.text === shown.text &&
        prev.color === shown.color
      ) {
        prev.end = end;
        return;
      }
      cells.push({
        lane,
        start: e.pos,
        end,
        column: columnOf.get(e.pos) ?? 0,
        raw: e.raw,
        text: shown.text,
        color: shown.color
      });
    });
  }

  return {
    lanes,
    axis,
    positions,
    positionLabels: positions.map(p => positionLabel.get(p) ?? String(p)),
    cells,
    legend:
      legendColors.size > MAX_LEGEND_VALUES
        ? []
        : Array.from(legendColors, ([text, color]) => ({ text, color }))
  };
}

/** Text from a query, made safe to put in the HTML of a tooltip. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Black or white text, whichever reads better on a concrete `#rrggbb` or `rgb()` fill. */
export function contrastText(fill: unknown): string {
  if (typeof fill !== 'string') return '#ffffff';
  let r: number;
  let g: number;
  let b: number;
  const hex = fill.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const v = parseInt(hex[1], 16);
    r = (v >> 16) & 255;
    g = (v >> 8) & 255;
    b = v & 255;
  } else {
    const parts = fill.match(/[\d.]+/g);
    if (!parts || parts.length < 3) return '#ffffff';
    [r, g, b] = parts.slice(0, 3).map(Number);
  }
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6 ? '#111111' : '#ffffff';
}
