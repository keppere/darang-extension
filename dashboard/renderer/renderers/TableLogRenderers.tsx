import React from 'react';
import type { DashboardWidgetOptions, FieldConfig, ValueMapping } from '@shared/types/query.types';
import { formatValue } from '@ext/dashboard/renderer/utils/dashboard';
import {
  applyValueMappings,
  thresholdColorFor,
  toNumberOrNull
} from '@ext/dashboard/renderer/utils/fieldDisplay';
import { MarkdownText } from './MarkdownText';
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
  if (options?.textColor) {
    style.color = options.textColor;
  }

  return style;
}

export { StatCardRenderer } from './StatCardRenderer';
export type { StatCardProps } from './StatCardRenderer';

interface BarGaugeProps {
  rows: Record<string, unknown>[];
  fields: DashboardWidgetField[];
  labelColumn?: string;
  valueColumn?: string;
  options?: DashboardWidgetOptions;
  fieldConfig?: FieldConfig;
  /** Palette color of the n-th bar (an explicit series color for its label wins). */
  getSeriesColor: (key: string, index: number) => string;
}

interface BarGaugeItem {
  name: string;
  /** Share of the track filled, 0 to 100. */
  pct: number;
  text: string;
  color: string;
}

/** Each row as a bar: its label, how full it is, its value's text and its color. */
function barGaugeItems({
  rows,
  fields,
  labelColumn,
  valueColumn,
  options,
  fieldConfig,
  getSeriesColor
}: BarGaugeProps): BarGaugeItem[] {
  const labelCol = labelColumn || fields[0]?.name || '';
  const valCol =
    valueColumn || fields.find(f => f.name !== labelCol)?.name || fields[0]?.name || '';
  const values = rows.map(r => toNumberOrNull(r[valCol]));
  const dataMax = Math.max(...values.map(v => v ?? 0), 1) * 1.1;
  const minVal = options?.gaugeMin ?? fieldConfig?.min ?? options?.min ?? 0;
  const maxVal = options?.gaugeMax ?? fieldConfig?.max ?? options?.max ?? dataMax;
  const range = maxVal - minVal || 1;
  const unit = fieldConfig?.unit || options?.unit;
  const decimals = fieldConfig?.decimals;
  const byThresholds = options?.barGaugeColorMode === 'thresholds';

  return rows.map((r, i) => {
    const name = String(r[labelCol] ?? '') || `Row ${i + 1}`;
    const val = values[i];
    const mapped = applyValueMappings(r[valCol], fieldConfig?.mappings);
    const formatted =
      val === null
        ? '-'
        : unit && unit !== 'none'
          ? formatValue(val, unit, decimals)
          : decimals !== undefined && !Number.isInteger(val)
            ? val.toFixed(decimals)
            : val.toLocaleString();
    const color =
      mapped?.color ??
      (byThresholds && val !== null
        ? thresholdColorFor(val, fieldConfig?.thresholds, minVal, maxVal)
        : undefined) ??
      getSeriesColor(name, i);
    return {
      name,
      pct: val === null ? 0 : Math.min(Math.max(((val - minVal) / range) * 100, 0), 100),
      text: mapped?.text ?? formatted,
      color
    };
  });
}

const LCD_SEGMENTS = 20;

function LcdSegments({ pct, color, vertical }: { pct: number; color: string; vertical: boolean }) {
  return (
    <div
      className={`flex h-full w-full gap-px overflow-hidden rounded ${vertical ? 'flex-col-reverse' : ''}`}
    >
      {Array.from({ length: LCD_SEGMENTS }).map((_, seg) => {
        const segPct = ((seg + 1) / LCD_SEGMENTS) * 100;
        const lit = segPct <= pct;
        return (
          <div
            key={seg}
            className="flex-1 rounded-sm"
            style={{
              backgroundColor: lit ? color : 'var(--color-bg-base)',
              opacity: lit ? 0.5 + (segPct / 100) * 0.5 : 0.2
            }}
          />
        );
      })}
    </div>
  );
}

export function BarGaugeRenderer(props: BarGaugeProps) {
  const { options } = props;
  const items = barGaugeItems(props);
  const isVertical = options?.barGaugeOrientation === 'vertical';
  // ── barGaugeRowHeight: thickness of each bar track in px ──
  const trackHeight = options?.barGaugeRowHeight ?? 14;
  // ── barGaugeMode: 'basic' | 'lcd' | 'gradient' ──
  const gaugeMode = options?.barGaugeMode ?? 'basic';
  const showValue = options?.barGaugeShowValue !== false;
  const containerStyle = getContainerStyle(options);

  const fillStyle = (item: BarGaugeItem): React.CSSProperties =>
    gaugeMode === 'gradient'
      ? {
          background: `linear-gradient(${isVertical ? 'to top' : 'to right'}, var(--color-bg-base), ${item.color})`
        }
      : { backgroundColor: item.color };

  if (isVertical) {
    return (
      <div
        className="bg-bg-panel flex h-full w-full flex-row items-stretch gap-3 overflow-x-auto rounded p-4 text-xs transition-all"
        style={containerStyle}
      >
        {items.map((item, i) => (
          <div
            key={i}
            className="flex flex-1 flex-col items-center gap-1"
            style={{ minWidth: Math.max(32, trackHeight) }}
          >
            {showValue && (
              <span
                className="font-mono text-[10px]"
                style={{ color: options?.textColor || item.color }}
              >
                {item.text}
              </span>
            )}
            <div
              className="bg-bg-base relative min-h-[60px] flex-1 overflow-hidden rounded-sm"
              style={{ width: `${trackHeight}px` }}
            >
              {gaugeMode === 'lcd' ? (
                <LcdSegments pct={item.pct} color={item.color} vertical />
              ) : (
                <div
                  className="absolute inset-x-0 bottom-0 rounded-sm transition-all duration-300"
                  style={{ height: `${item.pct}%`, ...fillStyle(item) }}
                />
              )}
            </div>
            <span
              className="text-text-primary text-center text-[10px] leading-tight font-medium"
              style={{ color: options?.textColor, maxWidth: 80 }}
            >
              {item.name}
            </span>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      className="bg-bg-panel flex h-full w-full flex-col gap-2 overflow-y-auto rounded p-4 text-xs transition-all"
      style={containerStyle}
    >
      {items.map((item, i) => (
        <div key={i} className="flex flex-col gap-1">
          <div className="flex justify-between gap-2 text-xs">
            <span
              className="text-text-primary truncate font-medium"
              style={{ color: options?.textColor }}
            >
              {item.name}
            </span>
            {showValue && (
              <span
                className="shrink-0 font-mono"
                style={{ color: options?.textColor || item.color }}
              >
                {item.text}
              </span>
            )}
          </div>
          <div
            className="bg-bg-base w-full overflow-hidden rounded-full"
            style={{ height: trackHeight }}
          >
            {gaugeMode === 'lcd' ? (
              <LcdSegments pct={item.pct} color={item.color} vertical={false} />
            ) : (
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: `${item.pct}%`, ...fillStyle(item) }}
              />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Log level color map ───────────────────────────────────────────────────────
function getLevelColor(level: string): string {
  const l = level.toLowerCase();
  if (l === 'error' || l === 'fatal' || l === 'crit') return 'var(--color-error)';
  if (l === 'warn' || l === 'warning') return 'var(--color-warning)';
  if (l === 'info') return 'var(--color-accent)';
  if (l === 'debug') return 'var(--color-text-muted)';
  return 'var(--color-text-secondary)';
}

interface LogsRendererProps {
  rows: Record<string, unknown>[];
  options?: DashboardWidgetOptions;
}

export function LogsRenderer({ rows, options }: LogsRendererProps) {
  const containerStyle = getContainerStyle(options);

  // ── logsLevelColumn: column that contains log level (error/warn/info/debug) ──
  const levelCol = options?.logsLevelColumn || null;
  // ── logsTimestampColumn: column to display as the timestamp prefix ──
  const timestampCol = options?.logsTimestampColumn || null;
  // ── logsWrapLines: wrap long lines vs. horizontal scroll ──
  const wrapLines = options?.logsWrapLines ?? false;

  return (
    <div
      className="bg-bg-panel text-text-primary flex h-full w-full flex-col overflow-y-auto rounded p-3 font-mono text-xs leading-relaxed transition-all"
      style={containerStyle}
    >
      {rows.map((r, i) => {
        const level = levelCol ? String(r[levelCol] || '') : null;
        const levelColor = level ? getLevelColor(level) : undefined;
        const timestamp = timestampCol ? String(r[timestampCol] || '') : null;

        // Build the log message: exclude level and timestamp columns from the body
        const excludeKeys = new Set([levelCol, timestampCol].filter(Boolean) as string[]);
        const bodyParts = Object.entries(r)
          .filter(([k]) => !excludeKeys.has(k))
          .map(([, v]) => (typeof v === 'object' ? JSON.stringify(v) : String(v)));
        const bodyText = bodyParts.join(' ');

        return (
          <div
            key={i}
            className="hover:bg-bg-hover border-border/20 flex items-start gap-2 rounded border-b px-1.5 py-0.5"
            style={{
              borderLeftColor: levelColor,
              borderLeftWidth: levelColor ? 2 : 0,
              borderLeftStyle: 'solid'
            }}
          >
            <span className="text-text-muted shrink-0 text-[10px] select-none">
              {(i + 1).toString().padStart(3, '0')}
            </span>
            {timestamp && (
              <span className="text-text-muted shrink-0 text-[10px] select-none">{timestamp}</span>
            )}
            {level && (
              <span
                className="shrink-0 rounded px-1 text-[9px] font-bold uppercase"
                style={{
                  color: levelColor,
                  backgroundColor: `${levelColor}22`
                }}
              >
                {level}
              </span>
            )}
            <span
              className={
                wrapLines ? 'break-all' : 'overflow-hidden text-ellipsis whitespace-nowrap'
              }
            >
              {bodyText || JSON.stringify(r)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

interface TextRendererProps {
  rows: Record<string, unknown>[];
  fields: DashboardWidgetField[];
  options?: DashboardWidgetOptions;
}

export function TextCardRenderer({ rows, fields, options }: TextRendererProps) {
  const text = options?.markdownText || String(rows[0]?.[fields[0]?.name ?? ''] ?? '');

  return (
    <div
      className="bg-bg-panel text-text-primary h-full w-full overflow-y-auto rounded p-4 text-xs"
      style={getContainerStyle(options)}
    >
      {text ? (
        <MarkdownText text={text} />
      ) : (
        <span className="text-text-muted">No text yet. Write it in the widget&apos;s Setup.</span>
      )}
    </div>
  );
}

interface TableRendererProps {
  rows: Record<string, unknown>[];
  fields: DashboardWidgetField[];
  options?: DashboardWidgetOptions;
  /** Value mappings: a matched cell shows the mapping's text and is tinted with its color. */
  mappings?: ValueMapping[];
}

export function TableRenderer({ rows, fields, options, mappings }: TableRendererProps) {
  const containerStyle = getContainerStyle(options);

  // ── tableStriped: alternate row shading ──
  const striped = options?.tableStriped ?? false;
  // ── tableColorColumn: column whose value drives row background color (as CSS color) ──
  const colorCol = options?.tableColorColumn || null;

  return (
    <div
      className="bg-bg-panel flex h-full w-full flex-col overflow-hidden rounded text-xs transition-all"
      style={containerStyle}
    >
      <div className="flex-1 overflow-auto">
        <table className="w-full border-collapse text-left">
          <thead className="bg-bg-surface text-text-muted border-border sticky top-0 border-b text-[11px] font-semibold">
            <tr>
              {fields.map(f => (
                <th key={f.name} className="px-3 py-2 whitespace-nowrap">
                  {f.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-border/30 divide-y">
            {rows.map((r, i) => {
              // ── Striped: every other row gets a subtle background ──
              const stripedBg = striped && i % 2 === 1 ? 'var(--color-bg-surface)' : undefined;
              // ── Color column: use cell value as the row highlight color ──
              const rowHighlight = colorCol && r[colorCol] ? `${String(r[colorCol])}22` : undefined;

              return (
                <tr
                  key={i}
                  className="hover:bg-bg-hover transition-colors"
                  style={{ backgroundColor: rowHighlight || stripedBg }}
                >
                  {fields.map(f => {
                    // If this is the color column, show a colored badge
                    const isCellColorCol = f.name === colorCol;
                    const cellColor = isCellColorCol ? String(r[f.name] || '') : undefined;
                    const mapped = isCellColorCol ? null : applyValueMappings(r[f.name], mappings);

                    if (mapped) {
                      return (
                        <td
                          key={f.name}
                          className="px-3 py-1.5 font-medium whitespace-nowrap"
                          style={{
                            color: mapped.color || options?.textColor,
                            backgroundColor: mapped.color
                              ? `color-mix(in srgb, ${mapped.color} 14%, transparent)`
                              : undefined
                          }}
                        >
                          {mapped.text ??
                            (r[f.name] === null || r[f.name] === undefined
                              ? ''
                              : String(r[f.name]))}
                        </td>
                      );
                    }

                    return (
                      <td
                        key={f.name}
                        className="text-text-primary px-3 py-1.5 font-normal whitespace-nowrap"
                        style={{ color: options?.textColor }}
                      >
                        {isCellColorCol && cellColor ? (
                          <span className="inline-flex items-center gap-1">
                            <span
                              className="inline-block h-2 w-2 rounded-full"
                              style={{ backgroundColor: cellColor }}
                            />
                            {cellColor}
                          </span>
                        ) : r[f.name] !== undefined ? (
                          String(r[f.name])
                        ) : (
                          ''
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
