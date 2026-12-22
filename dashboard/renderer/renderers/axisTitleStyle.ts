import type { DashboardWidgetOptions } from '@shared/types/query.types';

/**
 * Builds the ECharts `nameTextStyle` object for an axis title, honouring the
 * user-configurable axis-title styling controls (color / size / bold / italic).
 * Any `var(--token, fallback)` value returned here is resolved to a concrete
 * color by `resolveThemeColors` before the canvas render.
 */
export function axisTitleStyle(options?: DashboardWidgetOptions): Record<string, unknown> {
  return {
    color: options?.axisTitleColor || options?.textColor || 'var(--color-text-muted)',
    fontSize: options?.axisTitleFontSize || undefined,
    fontWeight: options?.axisTitleBold ? ('bold' as const) : undefined,
    fontStyle: options?.axisTitleItalic ? ('italic' as const) : undefined
  };
}
