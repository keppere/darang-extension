import React from 'react';
import type { DashboardWidgetType } from '@shared/types/query.types';

// ── Thumbnail drawing helpers: every preview is an 80×48 card in the theme's colors ──
const ACCENT = 'var(--color-accent)';
const WARN = 'var(--color-warning)';
const OK = 'var(--color-success)';
const BAD = 'var(--color-error)';
const AI = 'var(--color-ai)';
const MUTED = 'var(--color-border)';
const GRID = 'color-mix(in srgb, var(--color-border) 40%, transparent)';

function Thumb({ children }: { children: React.ReactNode }) {
  return (
    <svg
      width="100%"
      height="100%"
      viewBox="0 0 80 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect
        width="80"
        height="48"
        fill="var(--color-bg-surface)"
        rx="4"
        stroke="var(--color-border)"
        strokeWidth="1"
      />
      {children}
    </svg>
  );
}

function Gridlines() {
  return (
    <>
      {[12, 24, 36].map(y => (
        <line key={y} x1="10" y1={y} x2="70" y2={y} stroke={GRID} strokeWidth="0.75" />
      ))}
    </>
  );
}

function Line({ d, color = ACCENT, dashed }: { d: string; color?: string; dashed?: boolean }) {
  return (
    <path
      d={d}
      stroke={color}
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={dashed ? '3 2' : undefined}
    />
  );
}

function Area({
  d,
  color = ACCENT,
  opacity = 0.3
}: {
  d: string;
  color?: string;
  opacity?: number;
}) {
  return <path d={d} fill={color} opacity={opacity} />;
}

/** Vertical bars: [x, y, height] each, 6 wide. */
function Columns({ bars, color = ACCENT }: { bars: [number, number, number][]; color?: string }) {
  return (
    <>
      {bars.map(([x, y, h], i) => (
        <rect key={i} x={x} y={y} width="6" height={h} rx="1" fill={color} />
      ))}
    </>
  );
}

/** Horizontal bars: [y, width] each, from x = 12, 6 tall. */
function Bars({ bars, color = ACCENT }: { bars: [number, number][]; color?: string }) {
  return (
    <>
      {bars.map(([y, w], i) => (
        <rect key={i} x="12" y={y} width={w} height="6" rx="1" fill={color} />
      ))}
    </>
  );
}

function CellGrid({ fill }: { fill: (row: number, col: number) => [string, number] }) {
  return (
    <>
      {[0, 1, 2].map(row =>
        [0, 1, 2, 3, 4, 5].map(col => {
          const [color, opacity] = fill(row, col);
          return (
            <rect
              key={`${row}-${col}`}
              x={10 + col * 10}
              y={9 + row * 11}
              width="9"
              height="9.5"
              rx="1"
              fill={color}
              opacity={opacity}
            />
          );
        })
      )}
    </>
  );
}

const STATUS_COLORS = [
  OK,
  OK,
  WARN,
  OK,
  BAD,
  OK,
  OK,
  WARN,
  OK,
  OK,
  OK,
  BAD,
  OK,
  OK,
  OK,
  WARN,
  OK,
  OK
];

const CANDLES: [number, number, number, number, number, string][] = [
  [16, 12, 36, 18, 28, OK],
  [28, 16, 40, 22, 34, BAD],
  [40, 8, 30, 12, 24, OK],
  [52, 10, 34, 16, 26, OK],
  [64, 14, 38, 20, 32, BAD]
];

const LOG_LINES: [number, string][] = [
  [10, OK],
  [18, OK],
  [26, WARN],
  [34, BAD]
];

/** The 80×48 preview of each chart type in the picker. */
export const CHART_THUMBNAILS: Partial<Record<DashboardWidgetType, React.ReactNode>> = {
  auto: (
    <Thumb>
      <path
        d="M 40 12 L 43 21 L 52 24 L 43 27 L 40 36 L 37 27 L 28 24 L 37 21 Z"
        fill={ACCENT}
        opacity="0.8"
      />
      <circle cx="22" cy="16" r="3" fill={AI} />
      <circle cx="58" cy="32" r="2.5" fill={WARN} />
    </Thumb>
  ),
  stat: (
    <Thumb>
      <text
        x="12"
        y="24"
        fill="var(--color-text-primary)"
        fontSize="14"
        fontWeight="bold"
        fontFamily="sans-serif"
      >
        42.5K
      </text>
      <Line d="M 12 36 L 30 28 L 50 32 L 68 22" color={OK} />
    </Thumb>
  ),
  timeseries: (
    <Thumb>
      <Gridlines />
      <Area d="M 10 30 L 22 22 L 34 26 L 46 14 L 58 20 L 70 12 L 70 40 L 10 40 Z" opacity={0.15} />
      <Line d="M 10 30 L 22 22 L 34 26 L 46 14 L 58 20 L 70 12" />
      <Line d="M 10 36 L 22 32 L 34 34 L 46 28 L 58 30 L 70 26" color={WARN} />
    </Thumb>
  ),
  line: (
    <Thumb>
      <Gridlines />
      <Line d="M 15 32 L 32 16 L 48 26 L 65 10" />
    </Thumb>
  ),
  smoothline: (
    <Thumb>
      <Gridlines />
      <Line d="M 12 32 C 24 10, 34 10, 42 24 S 60 38, 68 14" />
    </Thumb>
  ),
  area: (
    <Thumb>
      <Gridlines />
      <Area d="M 10 32 L 25 18 L 42 26 L 58 12 L 70 20 L 70 40 L 10 40 Z" />
      <Line d="M 10 32 L 25 18 L 42 26 L 58 12 L 70 20" />
    </Thumb>
  ),
  stackedarea: (
    <Thumb>
      <Area d="M 10 30 L 30 22 L 50 26 L 70 16 L 70 40 L 10 40 Z" />
      <Area d="M 10 36 L 30 32 L 50 34 L 70 28 L 70 40 L 10 40 Z" color={WARN} opacity={0.6} />
    </Thumb>
  ),
  stackedarea100: (
    <Thumb>
      <rect x="10" y="8" width="60" height="32" fill={ACCENT} opacity="0.3" />
      <Area d="M 10 26 L 30 20 L 50 28 L 70 22 L 70 40 L 10 40 Z" color={WARN} opacity={0.6} />
    </Thumb>
  ),
  steppedarea: (
    <Thumb>
      <Area d="M 10 30 H 25 V 20 H 40 V 26 H 55 V 14 H 70 V 40 H 10 Z" />
      <Line d="M 10 30 H 25 V 20 H 40 V 26 H 55 V 14 H 70" />
    </Thumb>
  ),
  stackedsteppedarea: (
    <Thumb>
      <Area d="M 10 26 H 25 V 18 H 40 V 22 H 55 V 12 H 70 V 40 H 10 Z" />
      <Area d="M 10 34 H 25 V 30 H 40 V 32 H 55 V 28 H 70 V 40 H 10 Z" color={WARN} opacity={0.6} />
    </Thumb>
  ),
  stackedsteppedarea100: (
    <Thumb>
      <rect x="10" y="8" width="60" height="32" fill={ACCENT} opacity="0.3" />
      <Area d="M 10 28 H 25 V 22 H 40 V 30 H 55 V 24 H 70 V 40 H 10 Z" color={WARN} opacity={0.6} />
    </Thumb>
  ),
  combo: (
    <Thumb>
      <Columns
        bars={[
          [14, 24, 16],
          [28, 18, 22],
          [42, 26, 14],
          [56, 14, 26]
        ]}
        color={MUTED}
      />
      <Line d="M 17 20 L 31 12 L 45 22 L 59 10" color={WARN} />
    </Thumb>
  ),
  column: (
    <Thumb>
      <Gridlines />
      <Columns
        bars={[
          [16, 24, 16],
          [30, 14, 26],
          [44, 20, 20],
          [58, 10, 30]
        ]}
      />
    </Thumb>
  ),
  stackedcolumn: (
    <Thumb>
      <Columns
        bars={[
          [16, 22, 18],
          [30, 14, 26],
          [44, 18, 22],
          [58, 10, 30]
        ]}
      />
      <Columns
        bars={[
          [16, 32, 8],
          [30, 28, 12],
          [44, 30, 10],
          [58, 26, 14]
        ]}
        color={WARN}
      />
    </Thumb>
  ),
  stackedcolumn100: (
    <Thumb>
      <Columns
        bars={[
          [16, 8, 32],
          [30, 8, 32],
          [44, 8, 32],
          [58, 8, 32]
        ]}
      />
      <Columns
        bars={[
          [16, 26, 14],
          [30, 20, 20],
          [44, 30, 10],
          [58, 24, 16]
        ]}
        color={WARN}
      />
    </Thumb>
  ),
  bar: (
    <Thumb>
      <Bars
        bars={[
          [9, 44],
          [19, 30],
          [29, 52],
          [39, 20]
        ]}
      />
    </Thumb>
  ),
  stackedbar: (
    <Thumb>
      <Bars
        bars={[
          [9, 44],
          [19, 30],
          [29, 52],
          [39, 20]
        ]}
      />
      <Bars
        bars={[
          [9, 18],
          [19, 12],
          [29, 24],
          [39, 8]
        ]}
        color={WARN}
      />
    </Thumb>
  ),
  stackedbar100: (
    <Thumb>
      <Bars
        bars={[
          [9, 56],
          [19, 56],
          [29, 56],
          [39, 56]
        ]}
      />
      <Bars
        bars={[
          [9, 24],
          [19, 36],
          [29, 16],
          [39, 30]
        ]}
        color={WARN}
      />
    </Thumb>
  ),
  histogram: (
    <Thumb>
      {[
        [12, 34, 6],
        [20, 26, 14],
        [28, 16, 24],
        [36, 10, 30],
        [44, 18, 22],
        [52, 28, 12],
        [60, 34, 6]
      ].map(([x, y, h], i) => (
        <rect key={i} x={x} y={y} width="7.5" height={h} fill={ACCENT} opacity="0.85" />
      ))}
    </Thumb>
  ),
  pie: (
    <Thumb>
      <path d="M 40 24 L 40 8 A 16 16 0 0 1 54 32 Z" fill={ACCENT} />
      <path d="M 40 24 L 54 32 A 16 16 0 1 1 40 8 Z" fill={WARN} />
    </Thumb>
  ),
  doughnut: (
    <Thumb>
      <path d="M 40 24 L 40 8 A 16 16 0 1 1 24 24 Z" fill={ACCENT} />
      <path d="M 40 24 L 24 24 A 16 16 0 0 1 40 8 Z" fill={WARN} />
      <circle cx="40" cy="24" r="8" fill="var(--color-bg-surface)" />
    </Thumb>
  ),
  funnel: (
    <Thumb>
      <path d="M 14 8 H 66 L 60 17 H 20 Z" fill={ACCENT} />
      <path d="M 21 19 H 59 L 53 28 H 27 Z" fill={WARN} />
      <path d="M 28 30 H 52 L 46 39 H 34 Z" fill={OK} />
    </Thumb>
  ),
  treemap: (
    <Thumb>
      <rect x="8" y="7" width="36" height="34" rx="1" fill={ACCENT} />
      <rect x="46" y="7" width="26" height="18" rx="1" fill={WARN} />
      <rect x="46" y="27" width="12" height="14" rx="1" fill={OK} />
      <rect x="60" y="27" width="12" height="14" rx="1" fill={AI} />
    </Thumb>
  ),
  gauge: (
    <Thumb>
      <path
        d="M 22 34 A 20 20 0 1 1 58 34"
        stroke={MUTED}
        strokeWidth="4"
        strokeLinecap="round"
        fill="none"
      />
      <path
        d="M 22 34 A 20 20 0 0 1 50 18"
        stroke={ACCENT}
        strokeWidth="4"
        strokeLinecap="round"
        fill="none"
      />
      <line
        x1="40"
        y1="34"
        x2="48"
        y2="20"
        stroke="var(--color-text-primary)"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </Thumb>
  ),
  bargauge: (
    <Thumb>
      <Bars
        bars={[
          [9, 56],
          [19, 56],
          [29, 56],
          [39, 56]
        ]}
        color={MUTED}
      />
      <Bars
        bars={[
          [9, 44],
          [19, 22]
        ]}
        color={OK}
      />
      <Bars bars={[[29, 50]]} color={BAD} />
      <Bars bars={[[39, 34]]} color={WARN} />
    </Thumb>
  ),
  statetimeline: (
    <Thumb>
      <rect x="10" y="10" width="22" height="8" fill={OK} />
      <rect x="33" y="10" width="12" height="8" fill={BAD} />
      <rect x="46" y="10" width="24" height="8" fill={OK} />
      <rect x="10" y="22" width="34" height="8" fill={WARN} />
      <rect x="45" y="22" width="25" height="8" fill={OK} />
      <rect x="10" y="34" width="14" height="8" fill={OK} />
      <rect x="25" y="34" width="45" height="8" fill={ACCENT} />
    </Thumb>
  ),
  statushistory: (
    <Thumb>
      <CellGrid fill={(row, col) => [STATUS_COLORS[row * 6 + col], 1]} />
    </Thumb>
  ),
  heatmap: (
    <Thumb>
      <CellGrid fill={(row, col) => [ACCENT, 0.15 + (((row + 1) * (col + 2)) % 7) / 8]} />
    </Thumb>
  ),
  scatter: (
    <Thumb>
      <Gridlines />
      {[
        [16, 32],
        [24, 26],
        [30, 30],
        [38, 20],
        [46, 22],
        [52, 14],
        [62, 12],
        [34, 36]
      ].map(([cx, cy], i) => (
        <circle key={i} cx={cx} cy={cy} r="2.5" fill={i % 3 === 0 ? WARN : ACCENT} />
      ))}
      <Line d="M 12 36 L 68 10" color={MUTED} dashed />
    </Thumb>
  ),
  radar: (
    <Thumb>
      <path d="M 40 6 L 57 18 L 51 40 L 29 40 L 23 18 Z" stroke={MUTED} fill="none" />
      <path
        d="M 40 12 L 52 20 L 46 34 L 32 36 L 28 20 Z"
        fill={ACCENT}
        opacity="0.35"
        stroke={ACCENT}
      />
    </Thumb>
  ),
  candlestick: (
    <Thumb>
      {CANDLES.map(([x, top, bottom, bodyTop, bodyBottom, color], i) => (
        <g key={i}>
          <line x1={x} y1={top} x2={x} y2={bottom} stroke={color} strokeWidth="1" />
          <rect x={x - 3} y={bodyTop} width="6" height={bodyBottom - bodyTop} fill={color} />
        </g>
      ))}
    </Thumb>
  ),
  table: (
    <Thumb>
      <rect x="10" y="9" width="60" height="7" fill={ACCENT} opacity="0.35" />
      {[19, 26, 33].map(y => (
        <g key={y}>
          <rect x="10" y={y} width="18" height="4" rx="1" fill={MUTED} />
          <rect x="32" y={y} width="16" height="4" rx="1" fill={MUTED} />
          <rect x="52" y={y} width="18" height="4" rx="1" fill={MUTED} />
        </g>
      ))}
    </Thumb>
  ),
  logs: (
    <Thumb>
      {LOG_LINES.map(([y, color]) => (
        <g key={y}>
          <rect x="10" y={y} width="3" height="5" fill={color} />
          <rect x="16" y={y + 1} width="14" height="3" rx="1" fill={MUTED} />
          <rect x="33" y={y + 1} width="37" height="3" rx="1" fill={MUTED} opacity="0.7" />
        </g>
      ))}
    </Thumb>
  ),
  text: (
    <Thumb>
      <rect
        x="12"
        y="10"
        width="32"
        height="5"
        rx="1"
        fill="var(--color-text-primary)"
        opacity="0.7"
      />
      <rect x="12" y="20" width="56" height="3" rx="1" fill={MUTED} />
      <rect x="12" y="26" width="50" height="3" rx="1" fill={MUTED} />
      <rect x="12" y="32" width="54" height="3" rx="1" fill={MUTED} />
    </Thumb>
  )
};
