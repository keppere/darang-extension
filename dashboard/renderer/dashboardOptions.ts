// Selectable values shared by the dashboard toolbar and the widget config drawer.

/** Keys understood by `resolveTimeRange` in `src/utils/dashboard.ts`. */
export const TIME_RANGE_OPTIONS = [
  { value: '5m', label: 'Last 5 minutes' },
  { value: '15m', label: 'Last 15 minutes' },
  { value: '30m', label: 'Last 30 minutes' },
  { value: '1h', label: 'Last 1 hour' },
  { value: '3h', label: 'Last 3 hours' },
  { value: '6h', label: 'Last 6 hours' },
  { value: '12h', label: 'Last 12 hours' },
  { value: '24h', label: 'Last 24 hours' },
  { value: '2d', label: 'Last 2 days' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: '6M', label: 'Last 6 months' },
  { value: '1y', label: 'Last 1 year' },
  { value: '2y', label: 'Last 2 years' },
  { value: '5y', label: 'Last 5 years' },
  { value: 'today', label: 'Today so far' },
  { value: 'thisWeek', label: 'This week so far' },
  { value: 'thisMonth', label: 'This month so far' },
  { value: 'thisYear', label: 'This year so far' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'dayBeforeYesterday', label: 'Day before yesterday' },
  { value: 'thisDayLastWeek', label: 'This day last week' },
  { value: 'previousWeek', label: 'Previous week' },
  { value: 'previousMonth', label: 'Previous month' },
  { value: 'previousYear', label: 'Previous year' }
];

/** Values understood by `parseRefreshIntervalMs` in `execution/refreshSchedule.ts` (`off` disables). */
export const REFRESH_INTERVAL_OPTIONS = [
  { value: 'off', label: 'Off (Disable)' },
  { value: '5s', label: '5 seconds' },
  { value: '10s', label: '10 seconds' },
  { value: '30s', label: '30 seconds' },
  { value: '1m', label: '1 minute' },
  { value: '5m', label: '5 minutes' },
  { value: '15m', label: '15 minutes' },
  { value: '30m', label: '30 minutes' },
  { value: '1h', label: '1 hour' },
  { value: '2h', label: '2 hours' }
];

/** Values understood by `DashboardToolbar` and time macros ('local', 'UTC' or IANA zone ids). */
export const TIMEZONE_OPTIONS = [
  { value: 'local', label: 'Browser local' },
  { value: 'UTC', label: 'UTC' },
  { value: 'America/New_York', label: 'New York' },
  { value: 'America/Chicago', label: 'Chicago' },
  { value: 'America/Denver', label: 'Denver' },
  { value: 'America/Los_Angeles', label: 'Los Angeles' },
  { value: 'America/Sao_Paulo', label: 'Sao Paulo' },
  { value: 'Europe/London', label: 'London' },
  { value: 'Europe/Paris', label: 'Paris' },
  { value: 'Europe/Berlin', label: 'Berlin' },
  { value: 'Asia/Dubai', label: 'Dubai' },
  { value: 'Asia/Kolkata', label: 'Kolkata' },
  { value: 'Asia/Singapore', label: 'Singapore' },
  { value: 'Asia/Tokyo', label: 'Tokyo' },
  { value: 'Australia/Sydney', label: 'Sydney' }
];
