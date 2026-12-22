/**
 * Deep-clone an ECharts option object, resolving every `var(--…)` string it
 * contains into a canvas-safe color value. Arrays and nested objects are walked;
 * functions (e.g. label formatters) are preserved by reference.
 *
 * Pass the chart's own container as `contextEl` so tokens overridden on that
 * subtree resolve to the values the chart is actually rendered under.
 */
declare function resolveThemeColors<T>(node: T, contextEl?: HTMLElement | null): T;
/**
 * Resolve a single colour string — typically `var(--token)` — to a concrete
 * value. For anywhere a token has to be handed to something that cannot parse
 * CSS, such as a canvas or a stored widget option.
 */
/** As {@link resolveCssColor}, but hex — for consumers that only accept it, like Monaco. */
declare function resolveCssColorHex(value: string, contextEl?: HTMLElement | null): string;
declare function resolveCssColor(value: string, contextEl?: HTMLElement | null): string;

declare const CHART_COLOR_PALETTES: Record<string, string[]>;
declare function resolveChartColorPalette(palette?: string): string[];

export { CHART_COLOR_PALETTES, resolveChartColorPalette, resolveCssColor, resolveCssColorHex, resolveThemeColors };
