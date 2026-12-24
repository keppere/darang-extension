import type { DashboardWidgetType } from '@shared/types/query.types';

/**
 * Which result columns a chart type reads, and what each one is called in the Setup tab. Every chart asks only for the
 * columns it uses, named for what they do in that chart (a pie's slices, a gauge's value, a candle's open price).
 */

/**
 * Where a choice is kept: `x` xAxisColumn, `series` yAxisColumns, `y` the first of yAxisColumns, `label` labelColumn,
 * `value` valueColumn, `group` options.timelineGroupColumn, and the candle prices options.candle*Column.
 */
export type MappingSlot =
  'x' | 'series' | 'y' | 'label' | 'value' | 'group' | 'open' | 'high' | 'low' | 'close' | 'volume';

export interface MappingField {
  slot: MappingSlot;
  label: string;
  /** One line under the field on what the choice does. */
  hint?: string;
  /** Leaving it empty is fine: the chart guesses or does without. */
  optional?: boolean;
}

const LINE_LIKE: readonly DashboardWidgetType[] = [
  'line',
  'smoothline',
  'combo',
  'area',
  'stackedarea',
  'stackedarea100',
  'steppedarea',
  'stackedsteppedarea',
  'stackedsteppedarea100',
  'timeseries',
  'column',
  'stackedcolumn',
  'stackedcolumn100',
  'bar',
  'stackedbar',
  'stackedbar100'
];

const SLICES: readonly DashboardWidgetType[] = ['pie', 'doughnut', 'pie3d', 'funnel', 'treemap'];

export function mappingFieldsFor(type: DashboardWidgetType): MappingField[] {
  if (LINE_LIKE.includes(type)) {
    return [
      {
        slot: 'x',
        label: type === 'timeseries' ? 'Time' : 'Category / time',
        hint:
          type === 'bar' || type === 'stackedbar' || type === 'stackedbar100'
            ? 'One bar per row, labelled by this column'
            : 'The horizontal axis'
      },
      { slot: 'series', label: 'Value series', hint: 'One line or bar per column' }
    ];
  }
  if (SLICES.includes(type)) {
    const what = type === 'funnel' ? 'Stage' : type === 'treemap' ? 'Tile' : 'Slice';
    return [
      { slot: 'label', label: `${what} name` },
      { slot: 'value', label: `${what} size` }
    ];
  }
  switch (type) {
    case 'stat':
    case 'metric':
    case 'gauge':
      return [{ slot: 'value', label: 'Value', hint: 'Its rows are reduced to one number' }];
    case 'bargauge':
      return [
        { slot: 'label', label: 'Bar name' },
        { slot: 'value', label: 'Bar value' }
      ];
    case 'histogram':
      return [{ slot: 'value', label: 'Values to bucket' }];
    case 'heatmap':
      return [
        { slot: 'x', label: 'Columns (x)' },
        { slot: 'y', label: 'Rows (y)' },
        { slot: 'value', label: 'Cell value', hint: 'Sets each cell’s color' }
      ];
    case 'scatter':
    case 'xy':
      return [
        { slot: 'x', label: 'X (number)' },
        { slot: 'series', label: 'Y series', hint: 'One color of points per column' }
      ];
    case 'radar':
      return [
        { slot: 'x', label: 'Item name', hint: 'One shape per row' },
        { slot: 'series', label: 'Measures', hint: 'One spoke per column' }
      ];
    case 'statetimeline':
    case 'statushistory':
      return [
        { slot: 'x', label: 'Time' },
        { slot: 'series', label: 'State columns', hint: 'One row per column' },
        {
          slot: 'group',
          label: 'Row name column',
          hint: 'For long data (time, name, state): one row per name, state from the first state column',
          optional: true
        }
      ];
    case 'candlestick':
      return [
        { slot: 'x', label: 'Time' },
        { slot: 'open', label: 'Open', optional: true },
        { slot: 'high', label: 'High', optional: true },
        { slot: 'low', label: 'Low', optional: true },
        { slot: 'close', label: 'Close', optional: true },
        { slot: 'volume', label: 'Volume', hint: 'Shown when Volume is on', optional: true }
      ];
    default:
      // Table, logs and text show the rows as they come: no mapping.
      return [];
  }
}
