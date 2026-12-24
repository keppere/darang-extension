import React, { useMemo } from 'react';
import type {
  DashboardWidgetOptions,
  ThresholdStep,
  ValueMapping
} from '@shared/types/query.types';
import { getThresholdColor } from '@ext/dashboard/renderer/utils/dashboard';
import { applyValueMappings } from '@ext/dashboard/renderer/utils/fieldDisplay';
import { resolveCssColorHex } from '@host/renderer/themeColors';
import type { DashboardWidgetField } from './types';

function getContainerStyle(options?: DashboardWidgetOptions): React.CSSProperties {
  const style: React.CSSProperties = {};

  if (options?.backgroundColor && options.backgroundColor !== 'none') {
    style.backgroundColor = options.backgroundColor;
  }
  if (options?.fontFamily && options.fontFamily !== 'default') {
    style.fontFamily = options.fontFamily;
  }
  if (options?.borderColor && options.borderColor !== 'none') {
    style.borderColor =
      options.borderColor === 'default' ? 'var(--color-border)' : options.borderColor;
    style.borderWidth = '1px';
    style.borderStyle = 'solid';
  }

  return style;
}

/** Lightweight inline SVG sparkline — avoids a second echarts instance per stat tile. */
function Sparkline({
  values,
  mode,
  color
}: {
  values: number[];
  mode: 'line' | 'area' | 'bar';
  color: string;
}) {
  const width = 100;
  const height = 24;

  if (values.length < 2) return null;

  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const step = width / (values.length - 1);

  const points = values.map((v, i) => {
    const x = i * step;
    const y = height - ((v - min) / range) * height;
    return { x, y };
  });

  if (mode === 'bar') {
    const barWidth = Math.max(width / values.length - 1, 1);
    return (
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="h-6 w-full shrink-0"
      >
        {points.map((p, i) => (
          <rect
            key={i}
            x={p.x - barWidth / 2}
            y={p.y}
            width={barWidth}
            height={height - p.y}
            fill={color}
            opacity={0.85}
          />
        ))}
      </svg>
    );
  }

  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');

  if (mode === 'area') {
    const areaPath = `${linePath} L ${width} ${height} L 0 ${height} Z`;
    return (
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="h-6 w-full shrink-0"
      >
        <path d={areaPath} fill={color} opacity={0.2} />
        <path
          d={linePath}
          fill="none"
          stroke={color}
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    );
  }

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="h-6 w-full shrink-0"
    >
      <path
        d={linePath}
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export interface StatCardProps {
  title?: string;
  rows: Record<string, unknown>[];
  fields: DashboardWidgetField[];
  valueColumn?: string;
  options?: DashboardWidgetOptions;
  thresholdSteps?: ThresholdStep[];
  thresholdMode?: 'absolute' | 'percentage';
  /** Value mappings: a matched value shows the mapping's text and color instead. */
  mappings?: ValueMapping[];
  chartColors?: string[];
  theme?: 'dark' | 'light';
}

export function StatCardRenderer({
  rows,
  fields,
  valueColumn,
  options,
  thresholdSteps,
  thresholdMode,
  mappings,
  chartColors
}: StatCardProps) {
  const valCol = valueColumn || fields[0]?.name || '';
  const calcMode = options?.statCalc || 'last';

  // ── 1. Calculate Primary Stat Value based on statCalc ─────
  const numericValues = useMemo(() => {
    return rows.map(r => Number(r[valCol])).filter(n => typeof n === 'number' && !isNaN(n));
  }, [rows, valCol]);

  const { calculatedValue, isNumeric } = useMemo(() => {
    if (rows.length === 0) return { calculatedValue: '-', isNumeric: false };

    if (calcMode === 'count') {
      return { calculatedValue: rows.length, isNumeric: true };
    }

    if (numericValues.length === 0) {
      const rawVal = rows[rows.length - 1]?.[valCol] ?? rows[0]?.[valCol] ?? '-';
      return { calculatedValue: String(rawVal), isNumeric: false };
    }

    let val = 0;
    switch (calcMode) {
      case 'first':
        val = Number(rows[0]?.[valCol]) || numericValues[0] || 0;
        break;
      case 'max':
        val = Math.max(...numericValues);
        break;
      case 'min':
        val = Math.min(...numericValues);
        break;
      case 'mean': {
        const sum = numericValues.reduce((a, b) => a + b, 0);
        val = sum / numericValues.length;
        break;
      }
      case 'sum':
        val = numericValues.reduce((a, b) => a + b, 0);
        break;
      case 'last':
      default:
        val =
          Number(rows[rows.length - 1]?.[valCol]) || numericValues[numericValues.length - 1] || 0;
        break;
    }

    return { calculatedValue: val, isNumeric: true };
  }, [rows, valCol, calcMode, numericValues]);

  // ── 2. Format Value with Decimals, Prefix, Suffix ─────────
  const decimals = options?.statDecimals;
  const valueFormat = options?.statValueFormat || 'number';
  const prefix = options?.statPrefix || '';
  const rawSuffix = options?.statSuffix !== undefined ? options.statSuffix : options?.unit;
  const suffix = !rawSuffix || rawSuffix === 'none' ? '' : rawSuffix;

  const formattedValue = useMemo(() => {
    if (!isNumeric || typeof calculatedValue !== 'number') {
      return String(calculatedValue);
    }

    if (valueFormat === 'datetime') {
      return new Date(calculatedValue).toLocaleString();
    }

    if (valueFormat === 'duration') {
      const ms = calculatedValue;
      if (ms < 1000) return `${Math.round(ms)} ms`;
      const s = ms / 1000;
      if (s < 60) return `${s.toFixed(decimals ?? 1)} s`;
      const m = s / 60;
      if (m < 60) return `${Math.floor(m)}m ${Math.floor(s % 60)}s`;
      const h = m / 60;
      return `${Math.floor(h)}h ${Math.floor(m % 60)}m`;
    }

    if (valueFormat === 'bytes') {
      const b = calculatedValue;
      if (b < 1024) return `${Math.round(b)} B`;
      const kb = b / 1024;
      if (kb < 1024) return `${kb.toFixed(decimals ?? 1)} KB`;
      const mb = kb / 1024;
      if (mb < 1024) return `${mb.toFixed(decimals ?? 1)} MB`;
      const gb = mb / 1024;
      return `${gb.toFixed(decimals ?? 1)} GB`;
    }

    if (valueFormat === 'currency') {
      const formattedNum = calculatedValue.toLocaleString(undefined, {
        minimumFractionDigits: decimals !== undefined && decimals >= 0 ? decimals : 2,
        maximumFractionDigits: decimals !== undefined && decimals >= 0 ? decimals : 2
      });
      // If user hasn't supplied a custom prefix, default to '$'
      return prefix ? formattedNum : `$${formattedNum}`;
    }

    if (valueFormat === 'percent') {
      // If calculated value is already on 0-100 scale (absolute > 1), don't multiply by 100
      const displayVal = Math.abs(calculatedValue) <= 1 ? calculatedValue * 100 : calculatedValue;
      const formattedNum = displayVal.toLocaleString(undefined, {
        minimumFractionDigits: decimals !== undefined && decimals >= 0 ? decimals : 1,
        maximumFractionDigits: decimals !== undefined && decimals >= 0 ? decimals : 1
      });
      // If suffix already has '%', don't append another '%'
      return suffix.includes('%') ? formattedNum : `${formattedNum}%`;
    }

    if (decimals !== undefined && decimals >= 0) {
      return calculatedValue.toLocaleString(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
      });
    }

    return calculatedValue.toLocaleString();
  }, [calculatedValue, isNumeric, decimals, valueFormat, prefix, suffix]);

  // ── Threshold Color Mode (value / background / threshold) ─────
  // 'threshold' is treated identically to 'value' — both drive the value text
  // color from the same threshold-steps evaluation, they only differ historically.
  const colorMode = options?.statColorMode || 'none';
  const mapped = useMemo(
    () => applyValueMappings(calculatedValue, mappings),
    [calculatedValue, mappings]
  );
  const thresholdColor = useMemo(() => {
    // A mapped color wins over the threshold steps.
    if (mapped?.color) return mapped.color;
    if (colorMode === 'none' || !isNumeric || typeof calculatedValue !== 'number') {
      return undefined;
    }
    return getThresholdColor(
      calculatedValue,
      { mode: thresholdMode, steps: thresholdSteps },
      options?.max ?? 100
    );
  }, [mapped, colorMode, isNumeric, calculatedValue, thresholdMode, thresholdSteps, options?.max]);

  // ── Delta vs. previous row ─────────────────────────────────
  const delta = useMemo(() => {
    if (!options?.statShowDelta || numericValues.length < 2) return null;
    const prev = numericValues[numericValues.length - 2];
    const curr = numericValues[numericValues.length - 1];
    const absolute = curr - prev;
    const percent = prev !== 0 ? (absolute / Math.abs(prev)) * 100 : null;
    const isPositive = absolute > 0;
    const isFlat = absolute === 0;
    const invert = !!options?.statDeltaInvert;
    const isGood = isFlat ? null : invert ? !isPositive : isPositive;
    return { absolute, percent, isPositive, isFlat, isGood };
  }, [options?.statShowDelta, options?.statDeltaInvert, numericValues]);

  const deltaText = useMemo(() => {
    if (!delta) return '';
    const mode = options?.statDeltaMode || 'percent';
    const absStr = delta.absolute.toLocaleString(undefined, { maximumFractionDigits: 2 });
    const pctStr = delta.percent !== null ? `${Math.abs(delta.percent).toFixed(1)}%` : '—';
    if (mode === 'absolute') return absStr;
    if (mode === 'both') return `${absStr} (${pctStr})`;
    return pctStr;
  }, [delta, options?.statDeltaMode]);

  // ── 3. Layout Alignment Class Mappings ─────────────────────
  const valAlign = options?.statTextAlignment || 'left';
  const valAlignClass =
    valAlign === 'center'
      ? 'items-center text-center'
      : valAlign === 'right'
        ? 'items-end text-right'
        : 'items-start text-left';

  const subAlign = options?.statSubtitleAlignment || 'left';
  const subAlignClass =
    subAlign === 'center'
      ? 'items-center text-center'
      : subAlign === 'right'
        ? 'items-end text-right'
        : 'items-start text-left';

  const fontSize = options?.statFontSize ?? 32;
  const containerStyle = getContainerStyle(options);
  if (colorMode === 'background' && thresholdColor) {
    const hex = resolveCssColorHex(thresholdColor);
    containerStyle.backgroundColor = hex.startsWith('#') ? `${hex}26` : `${thresholdColor}26`;
  }

  const rawValueColor =
    (colorMode === 'value' ||
      colorMode === 'threshold' ||
      (colorMode === 'none' && mapped?.color)) &&
    thresholdColor
      ? thresholdColor
      : options?.textColor || undefined;
  const valueColor =
    rawValueColor === 'none' || rawValueColor === 'default' ? undefined : rawValueColor;

  const sparklineColor = chartColors?.[0] || 'var(--color-accent)';

  return (
    <div
      className="bg-bg-panel flex h-full w-full flex-col justify-between rounded p-4 transition-all"
      style={containerStyle}
    >
      {/* Subtitle (if configured) */}
      {options?.statSubtitle && (
        <div className={`flex w-full flex-col gap-0.5 ${subAlignClass}`}>
          <div
            className="text-text-muted overflow-hidden text-ellipsis whitespace-nowrap"
            style={{
              color: options?.statSubtitleColor || undefined,
              fontSize: options?.statSubtitleFontSize
                ? `${options.statSubtitleFontSize}px`
                : '11px',
              fontFamily: options?.statSubtitleFontFamily || options?.fontFamily || undefined,
              fontWeight: options?.statSubtitleBold ? 'bold' : 'normal',
              fontStyle: options?.statSubtitleItalic ? 'italic' : 'normal',
              opacity: options?.statSubtitleColor ? 1 : 0.75
            }}
          >
            {options.statSubtitle}
          </div>
        </div>
      )}

      {/* Primary Value */}
      <div className={`my-auto flex w-full flex-col py-1 ${valAlignClass}`}>
        <div
          className="text-text-primary flex flex-wrap items-baseline gap-1 leading-none tracking-tight"
          style={{
            fontSize: `${fontSize}px`,
            color: valueColor,
            fontFamily: options?.statFontFamily || options?.fontFamily || undefined,
            fontWeight: options?.statValueBold === false ? 'normal' : 'bold',
            fontStyle: options?.statValueItalic ? 'italic' : 'normal'
          }}
        >
          {mapped?.text !== undefined ? (
            <span>{mapped.text}</span>
          ) : (
            <>
              {prefix && <span>{prefix}</span>}
              <span>{formattedValue}</span>
              {suffix && <span className="ml-1">{suffix}</span>}
            </>
          )}
        </div>

        {delta && (
          <div
            className={`flex items-center gap-1 text-xs font-medium ${valAlignClass.includes('center') ? 'justify-center' : valAlignClass.includes('end') ? 'justify-end' : 'justify-start'}`}
            style={{
              color: delta.isFlat
                ? 'var(--color-text-muted)'
                : delta.isGood
                  ? 'var(--color-success)'
                  : 'var(--color-error)'
            }}
          >
            <span>{delta.isFlat ? '→' : delta.isPositive ? '▲' : '▼'}</span>
            <span>{deltaText}</span>
            {options?.statDeltaLabel && (
              <span className="text-text-muted font-normal">{options.statDeltaLabel}</span>
            )}
          </div>
        )}
      </div>

      {options?.sparklineMode && (
        <Sparkline values={numericValues} mode={options.sparklineMode} color={sparklineColor} />
      )}
    </div>
  );
}
