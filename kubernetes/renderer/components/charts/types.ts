/** A named line or area of a chart: one value per point, aligned with the chart's `times`. `null` is a gap. */
export interface ChartSeries {
  name: string;
  values: Array<number | null>;
  /** A theme token name (`--color-accent`, `--color-success`…): never a hex or rgb value. Default: the next of the chart palette. */
  color?: string;
}

/** A horizontal reference line (a pod's CPU request or limit). */
export interface ChartMarkLine {
  name: string;
  value: number;
  color?: string;
}

export interface LineChartProps {
  /** Millisecond timestamps, ascending. */
  times: number[];
  series: ChartSeries[];
  markLines?: ChartMarkLine[];
  /** `cores`, `MiB`, `%`: the axis and tooltip say it. */
  unit?: string;
  /** Digits after the point in the tooltip. */
  precision?: number;
  stacked?: boolean;
  height?: number;
  /** Shown while there are fewer than two points. */
  emptyText?: string;
  className?: string;
}

export type StackedAreaChartProps = Omit<LineChartProps, 'stacked'>;

/** One ring of a {@link ConcentricGaugeProps}: how much of the whole, with its own colour. Outer rings are bigger totals. */
export interface GaugeRing {
  name: string;
  value: number;
  color?: string;
}

export interface ConcentricGaugeProps {
  title: string;
  unit: string;
  /** The total the rings are shares of (capacity, or allocatable). */
  total: number;
  /** Innermost first: usage, then requests, limits... */
  rings: GaugeRing[];
  /** Centre text, e.g. `37%`. */
  centre?: string;
  /** The legend under the rings (default true); off when the page lists the same figures itself. */
  showLegend?: boolean;
  height?: number;
  emptyText?: string;
  className?: string;
}

export interface DonutSlice {
  name: string;
  value: number;
  color?: string;
}

export interface DonutProps {
  slices: DonutSlice[];
  centre?: string;
  height?: number;
  emptyText?: string;
  className?: string;
  /** Whether to draw the chart legend; defaults to true. */
  showLegend?: boolean;
}

export interface KubeChartProps {
  option: Record<string, unknown>;
  height?: number | string;
  className?: string;
}
