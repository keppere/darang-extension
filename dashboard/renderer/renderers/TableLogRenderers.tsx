import React from 'react';
import type { DashboardWidgetOptions } from '@shared/types/query.types';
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
  chartColors: string[];
}

export function BarGaugeRenderer({
  rows,
  fields,
  labelColumn,
  valueColumn,
  options,
  chartColors
}: BarGaugeProps) {
  const labelCol = labelColumn || fields[0]?.name || '';
  const valCol =
    valueColumn || fields.find(f => f.name !== labelCol)?.name || fields[0]?.name || '';

  const minVal =
    options?.gaugeMin !== undefined
      ? options.gaugeMin
      : options?.min !== undefined
        ? options.min
        : 0;
  const maxVal =
    options?.gaugeMax !== undefined
      ? options.gaugeMax
      : options?.max !== undefined
        ? options.max
        : Math.max(...rows.map(r => Number(r[valCol]) || 0), 1) * 1.1;
  const range = maxVal - minVal || 1;

  // ── barGaugeOrientation: 'horizontal' (default) or 'vertical' ──
  const isVertical = options?.barGaugeOrientation === 'vertical';
  // ── barGaugeRowHeight: height of each bar track in px (default 14) ──
  const trackHeight = options?.barGaugeRowHeight ?? 14;
  // ── barGaugeMode: 'basic' | 'lcd' | 'gradient' ──
  const gaugeMode = options?.barGaugeMode ?? 'basic';

  const containerStyle = getContainerStyle(options);

  if (isVertical) {
    // Vertical layout: bars go column-by-column
    return (
      <div
        className="bg-bg-panel flex h-full w-full flex-row items-end gap-3 overflow-x-auto rounded p-4 text-xs transition-all"
        style={containerStyle}
      >
        {rows.map((r, i) => {
          const name = String(r[labelCol] || `Row ${i + 1}`);
          const val = Number(r[valCol]) || 0;
          const pct = Math.min(Math.max(((val - minVal) / range) * 100, 0), 100);
          const color = chartColors[i % chartColors.length];
          const barBg =
            gaugeMode === 'gradient'
              ? `linear-gradient(to top, ${color}, var(--color-bg-base))`
              : color;

          return (
            <div
              key={i}
              className="flex flex-1 flex-col items-center gap-1"
              style={{ minWidth: Math.max(32, trackHeight) }}
            >
              <span
                className="text-text-muted font-mono text-[10px]"
                style={{ color: options?.textColor }}
              >
                {val.toLocaleString()}
              </span>
              <div
                className="bg-bg-base w-full flex-1 overflow-hidden rounded-sm"
                style={{ minHeight: '80px', width: `${trackHeight}px` }}
              >
                <div
                  className="w-full rounded-sm transition-all duration-300"
                  style={{
                    height: `${pct}%`,
                    marginTop: `${100 - pct}%`,
                    background: barBg
                  }}
                />
              </div>
              <span
                className="text-text-primary text-center text-[10px] leading-tight font-medium"
                style={{ color: options?.textColor, maxWidth: 60 }}
              >
                {name}
              </span>
            </div>
          );
        })}
      </div>
    );
  }

  // Horizontal layout (default)
  return (
    <div
      className="bg-bg-panel flex h-full w-full flex-col gap-2 overflow-y-auto rounded p-4 text-xs transition-all"
      style={containerStyle}
    >
      {rows.map((r, i) => {
        const name = String(r[labelCol] || `Row ${i + 1}`);
        const val = Number(r[valCol]) || 0;
        const pct = Math.min(Math.max(((val - minVal) / range) * 100, 0), 100);
        const color = chartColors[i % chartColors.length];

        // ── lcd mode: segmented bar ──
        const isLcd = gaugeMode === 'lcd';
        // ── gradient mode: fade from color to dim ──
        const isGradient = gaugeMode === 'gradient';
        const barStyle: React.CSSProperties = isGradient
          ? {
              width: `${pct}%`,
              background: `linear-gradient(to right, ${color}, var(--color-bg-base))`
            }
          : { width: `${pct}%`, backgroundColor: color };

        return (
          <div key={i} className="flex flex-col gap-1">
            <div className="flex justify-between text-xs">
              <span className="text-text-primary font-medium" style={{ color: options?.textColor }}>
                {name}
              </span>
              <span className="text-text-muted font-mono" style={{ color: options?.textColor }}>
                {val.toLocaleString()}
              </span>
            </div>
            {isLcd ? (
              // LCD: render segmented blocks
              <div
                className="flex w-full gap-px overflow-hidden rounded"
                style={{ height: trackHeight }}
              >
                {Array.from({ length: 20 }).map((_, seg) => {
                  const segPct = ((seg + 1) / 20) * 100;
                  return (
                    <div
                      key={seg}
                      className="flex-1 rounded-sm"
                      style={{
                        backgroundColor: segPct <= pct ? color : 'var(--color-bg-base)',
                        opacity: segPct <= pct ? 0.5 + (segPct / 100) * 0.5 : 0.2
                      }}
                    />
                  );
                })}
              </div>
            ) : (
              <div
                className="bg-bg-base w-full overflow-hidden rounded-full"
                style={{ height: trackHeight }}
              >
                <div className="h-full rounded-full transition-all duration-300" style={barStyle} />
              </div>
            )}
          </div>
        );
      })}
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
  title?: string;
  rows: Record<string, unknown>[];
  fields: DashboardWidgetField[];
  options?: DashboardWidgetOptions;
}

export function TextCardRenderer({ title, rows, fields, options }: TextRendererProps) {
  const textContent = String(
    options?.markdownText || rows[0]?.[fields[0]?.name || ''] || title || 'Text Card'
  );

  const containerStyle = getContainerStyle(options);

  return (
    <div
      className="bg-bg-panel text-text-primary flex h-full w-full flex-col overflow-y-auto rounded p-4 text-xs leading-relaxed transition-all"
      style={containerStyle}
    >
      <div className="whitespace-pre-wrap">{textContent}</div>
    </div>
  );
}

interface TableRendererProps {
  rows: Record<string, unknown>[];
  fields: DashboardWidgetField[];
  options?: DashboardWidgetOptions;
}

export function TableRenderer({ rows, fields, options }: TableRendererProps) {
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
