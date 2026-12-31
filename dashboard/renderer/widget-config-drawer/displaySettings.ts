import type {
  DashboardWidget,
  DashboardWidgetOptions,
  LegendOptions,
  ThresholdConfig,
  ThresholdStep,
  ValueMapping
} from '@shared/types/query.types';
import { isLegendShown } from '@ext/dashboard/renderer/utils/legendVisibility';

type LegendCalc = 'min' | 'max' | 'avg' | 'sum' | 'last' | 'count';

/** The settings the panel shows with a stand-in value where the widget stores none. */
export interface DisplaySettings {
  unit: string;
  /** Undefined: numbers are written as they are. */
  decimals: number | undefined;
  minBound: string;
  maxBound: string;
  thresholds: { mode: 'absolute' | 'percentage'; steps: ThresholdStep[] };
  mappings: ValueMapping[];
  legend: {
    show: boolean;
    displayMode: 'list' | 'table';
    placement: 'top' | 'bottom' | 'left' | 'right';
    calcs: LegendCalc[];
  };
}

type StoredDisplay = Pick<DashboardWidget, 'options' | 'fieldConfig'>;

const boundText = (value: number | undefined) => (value === undefined ? '' : String(value));
const boundValue = (text: string) => (text === '' ? undefined : Number(text));

export function displaySettingsOf({ options, fieldConfig }: StoredDisplay): DisplaySettings {
  const defaults = fieldConfig?.defaults;
  return {
    unit: defaults?.unit || options?.unit || 'none',
    decimals: defaults?.decimals,
    minBound: boundText(defaults?.min ?? options?.min),
    maxBound: boundText(defaults?.max ?? options?.max),
    thresholds: {
      mode: defaults?.thresholds?.mode || 'absolute',
      steps: defaults?.thresholds?.steps || [
        { color: 'var(--color-success)', value: null },
        { color: 'var(--color-error)', value: 80 }
      ]
    },
    mappings: defaults?.mappings || [],
    legend: {
      show: isLegendShown(options),
      displayMode: options?.legend?.displayMode || 'list',
      placement: options?.legend?.placement || 'bottom',
      calcs: (options?.legend?.calcs as LegendCalc[] | undefined) || ['last']
    }
  };
}

/** The options that make a chart use its threshold steps. */
const THRESHOLD_USES = [
  'thresholdsStyle',
  'gaugeThresholdColoring',
  'barGaugeColorMode',
  'statColorMode',
  'timelineColorMode'
] as const satisfies readonly (keyof DashboardWidgetOptions)[];

/**
 * The options and field config to store. Only a setting that differs from what the panel opened with is written: a
 * stand-in value written because something else was edited would change how the widget looks. Threshold steps are also
 * written once an option starts to use them, since the panel lists them as the steps in use.
 */
export function withDisplaySettings(
  stored: StoredDisplay,
  options: DashboardWidgetOptions | undefined,
  opened: DisplaySettings,
  current: DisplaySettings
): StoredDisplay {
  const changed = (key: keyof DisplaySettings) =>
    JSON.stringify(opened[key]) !== JSON.stringify(current[key]);

  const shared: { unit?: string; min?: number; max?: number } = {};
  if (changed('unit')) shared.unit = current.unit;
  if (changed('minBound')) shared.min = boundValue(current.minBound);
  if (changed('maxBound')) shared.max = boundValue(current.maxBound);

  const legend: LegendOptions | undefined = changed('legend') ? current.legend : undefined;
  const startsUsingSteps =
    !stored.fieldConfig?.defaults?.thresholds &&
    THRESHOLD_USES.some(key => options?.[key] !== stored.options?.[key]);
  const thresholds: ThresholdConfig | undefined =
    changed('thresholds') || startsUsingSteps ? current.thresholds : undefined;

  const defaults = {
    ...stored.fieldConfig?.defaults,
    ...shared,
    ...(changed('decimals') && { decimals: current.decimals }),
    ...(thresholds && { thresholds }),
    ...(changed('mappings') && {
      mappings: current.mappings.length > 0 ? current.mappings : undefined
    })
  };
  return {
    options: { ...options, ...shared, ...(legend && { legend }) },
    fieldConfig: { ...stored.fieldConfig, defaults }
  };
}
