import React from 'react';
import { Sparkles, TrendingUp, LineChart, BarChart2, PieChart, Sliders } from 'lucide-react';
import type { DashboardWidgetType } from '@shared/types/query.types';

interface ChartItem {
  value: DashboardWidgetType;
  label: string;
  icon: React.ReactNode;
  svg: React.ReactNode;
}

interface CategoryGroup {
  name: string;
  items: ChartItem[];
}

export const CHART_CATEGORIES: CategoryGroup[] = [
  {
    name: 'Auto & Basic',
    items: [
      {
        value: 'auto',
        label: 'Auto-detect',
        icon: <Sparkles size={14} />,
        svg: (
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
            <path
              d="M 40 12 L 43 21 L 52 24 L 43 27 L 40 36 L 37 27 L 28 24 L 37 21 Z"
              fill="var(--color-accent)"
              opacity="0.8"
            />
            <circle cx="22" cy="16" r="3" fill="var(--color-ai)" />
            <circle cx="58" cy="32" r="2.5" fill="var(--color-warning)" />
          </svg>
        )
      },
      {
        value: 'stat',
        label: 'Stat Card',
        icon: <TrendingUp size={14} />,
        svg: (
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
            <path
              d="M 12 36 L 30 28 L 50 32 L 68 22"
              stroke="var(--color-success)"
              strokeWidth="1.5"
              fill="none"
            />
          </svg>
        )
      }
    ]
  },
  {
    name: 'Line & Area',
    items: [
      {
        value: 'line',
        label: 'Line chart',
        icon: <LineChart size={14} />,
        svg: (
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
            <line
              x1="10"
              y1="12"
              x2="70"
              y2="12"
              stroke="color-mix(in srgb, var(--color-border) 40%, transparent)"
              strokeWidth="0.75"
            />
            <line
              x1="10"
              y1="24"
              x2="70"
              y2="24"
              stroke="color-mix(in srgb, var(--color-border) 40%, transparent)"
              strokeWidth="0.75"
            />
            <line
              x1="10"
              y1="36"
              x2="70"
              y2="36"
              stroke="color-mix(in srgb, var(--color-border) 40%, transparent)"
              strokeWidth="0.75"
            />
            <path
              d="M 15 32 L 32 16 L 48 26 L 65 10"
              stroke="var(--color-accent)"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )
      },
      {
        value: 'smoothline',
        label: 'Smooth line chart',
        icon: <LineChart size={14} />,
        svg: (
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
            <path
              d="M 15 34 C 28 34 32 14 48 24 C 58 30 60 12 68 12"
              stroke="var(--color-accent)"
              strokeWidth="1.5"
              fill="none"
              strokeLinecap="round"
            />
          </svg>
        )
      },
      {
        value: 'area',
        label: 'Area chart',
        icon: <LineChart size={14} />,
        svg: (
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
            <path
              d="M 15 38 L 32 20 L 50 28 L 65 14 L 65 38 Z"
              fill="color-mix(in srgb, var(--color-accent) 25%, transparent)"
            />
            <path
              d="M 15 38 L 32 20 L 50 28 L 65 14"
              stroke="var(--color-accent)"
              strokeWidth="1.5"
              fill="none"
            />
          </svg>
        )
      },
      {
        value: 'stackedarea',
        label: 'Stacked area',
        icon: <LineChart size={14} />,
        svg: (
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
            <path
              d="M 15 38 L 35 28 L 55 32 L 68 25 L 68 38 Z"
              fill="color-mix(in srgb, var(--color-warning) 30%, transparent)"
            />
            <path
              d="M 15 28 L 35 16 L 55 20 L 68 12 L 68 25 L 55 32 L 35 28 L 15 38 Z"
              fill="color-mix(in srgb, var(--color-accent) 30%, transparent)"
            />
          </svg>
        )
      }
    ]
  },
  {
    name: 'Column & Bar',
    items: [
      {
        value: 'column',
        label: 'Column chart',
        icon: <BarChart2 size={14} />,
        svg: (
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
            <rect x="16" y="24" width="10" height="16" fill="var(--color-accent)" rx="1" />
            <rect x="35" y="14" width="10" height="26" fill="var(--color-accent)" rx="1" />
            <rect x="54" y="20" width="10" height="20" fill="var(--color-accent)" rx="1" />
          </svg>
        )
      },
      {
        value: 'stackedcolumn',
        label: 'Stacked column',
        icon: <BarChart2 size={14} />,
        svg: (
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
            <rect x="18" y="26" width="12" height="12" fill="var(--color-warning)" rx="1" />
            <rect x="18" y="14" width="12" height="11" fill="var(--color-accent)" rx="1" />
            <rect x="50" y="22" width="12" height="16" fill="var(--color-warning)" rx="1" />
            <rect x="50" y="10" width="12" height="11" fill="var(--color-accent)" rx="1" />
          </svg>
        )
      },
      {
        value: 'bar',
        label: 'Bar chart',
        icon: <BarChart2 size={14} />,
        svg: (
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
            <rect x="12" y="12" width="36" height="8" fill="var(--color-accent)" rx="1" />
            <rect x="12" y="24" width="54" height="8" fill="var(--color-accent)" rx="1" />
            <rect x="12" y="36" width="28" height="8" fill="var(--color-accent)" rx="1" />
          </svg>
        )
      }
    ]
  },
  {
    name: 'Pie & Gauge',
    items: [
      {
        value: 'pie',
        label: 'Pie chart',
        icon: <PieChart size={14} />,
        svg: (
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
            <path d="M 40 24 L 40 8 A 16 16 0 0 1 54 32 Z" fill="var(--color-accent)" />
            <path d="M 40 24 L 54 32 A 16 16 0 1 1 40 8 Z" fill="var(--color-warning)" />
          </svg>
        )
      },
      {
        value: 'doughnut',
        label: 'Doughnut chart',
        icon: <PieChart size={14} />,
        svg: (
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
            <path d="M 40 24 L 40 8 A 16 16 0 1 1 24 24 Z" fill="var(--color-accent)" />
            <path d="M 40 24 L 24 24 A 16 16 0 0 1 40 8 Z" fill="var(--color-warning)" />
            <circle cx="40" cy="24" r="8" fill="var(--color-bg-surface)" />
          </svg>
        )
      },
      {
        value: 'gauge',
        label: 'Gauge chart',
        icon: <Sliders size={14} />,
        svg: (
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
            <path
              d="M 22 34 A 20 20 0 1 1 58 34"
              stroke="var(--color-border)"
              strokeWidth="4"
              strokeLinecap="round"
              fill="none"
            />
            <path
              d="M 22 34 A 20 20 0 0 1 50 18"
              stroke="var(--color-accent)"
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
          </svg>
        )
      }
    ]
  },
  {
    name: 'Tables & Logs',
    items: [
      {
        value: 'table',
        label: 'Data Table',
        icon: <Sliders size={14} />,
        svg: (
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
            <rect x="12" y="10" width="56" height="8" fill="var(--color-bg-panel)" rx="1" />
            <line x1="12" y1="24" x2="68" y2="24" stroke="var(--color-border)" strokeWidth="1" />
            <line x1="12" y1="34" x2="68" y2="34" stroke="var(--color-border)" strokeWidth="1" />
          </svg>
        )
      },
      {
        value: 'logs',
        label: 'Log Viewer',
        icon: <Sliders size={14} />,
        svg: (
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
            <rect x="12" y="12" width="4" height="4" fill="var(--color-error)" />
            <rect x="20" y="13" width="40" height="2" fill="var(--color-text-muted)" />
            <rect x="12" y="22" width="4" height="4" fill="var(--color-warning)" />
            <rect x="20" y="23" width="48" height="2" fill="var(--color-text-muted)" />
            <rect x="12" y="32" width="4" height="4" fill="var(--color-success)" />
            <rect x="20" y="33" width="32" height="2" fill="var(--color-text-muted)" />
          </svg>
        )
      }
    ]
  }
];
