import type { AIAppContext, AIResultPreview } from '@shared/types/ai.types';
import type { DashboardWidget, DashboardWidgetType } from '@shared/types/query.types';
import type { LiteSchema } from '@shared/ai/jsonSchemaLite';
import type {
  ExtensionAIPromptTool,
  ExtensionActionSpec,
  ExtensionAiContribution
} from '@host/shared/ai';

export type AIDashboardWidget = Omit<DashboardWidget, 'id' | 'output' | 'isRunning' | 'error'>;

export type AIDashboardWidgetInput = Partial<AIDashboardWidget> & {
  type: DashboardWidgetType;
  sql: string;
};

export type DashboardAction =
  | {
      type: 'create_dashboard';
      title: string;
      widgets: AIDashboardWidgetInput[];
    }
  | {
      type: 'add_dashboard_widgets';
      tabId?: string;
      widgets: AIDashboardWidgetInput[];
    }
  | {
      type: 'update_dashboard_widget';
      tabId?: string;
      widgetId: string;
      config: Partial<AIDashboardWidget>;
    }
  | {
      type: 'delete_dashboard_widget';
      tabId?: string;
      widgetId: string;
    }
  | {
      type: 'delete_dashboard';
      tabId?: string;
    };

export type AIDashboardWidgetSummary = AIDashboardWidget & {
  id: string;
  resultPreview?: AIResultPreview;
};

declare module '@shared/types/ai.types' {
  interface ExtensionAppActionMap {
    dashboard: DashboardAction;
  }
}

const str: LiteSchema = { type: 'string' };
const text: LiteSchema = { type: 'string', minLength: 1 };
const record: LiteSchema = { type: 'object' };
const obj = (properties: Record<string, LiteSchema>, required: string[] = []): LiteSchema => ({
  type: 'object',
  properties,
  required
});
const widgets: LiteSchema = {
  type: 'array',
  items: obj({ type: text, sql: str, title: str, options: record, fieldConfig: record }, ['type'])
};

export const dashboardActionCatalog: Record<
  DashboardAction['type'],
  ExtensionActionSpec<'dashboard'>
> = {
  create_dashboard: {
    domain: 'dashboard',
    params: obj({ title: text, widgets }, ['title']),
    riskTier: 'write'
  },
  add_dashboard_widgets: {
    domain: 'dashboard',
    params: obj({ tabId: str, widgets: { ...widgets, minItems: 1 } }, ['widgets']),
    riskTier: 'write'
  },
  update_dashboard_widget: {
    domain: 'dashboard',
    params: obj({ tabId: str, widgetId: text, config: record }, ['widgetId', 'config']),
    riskTier: 'write'
  },
  delete_dashboard_widget: {
    domain: 'dashboard',
    params: obj({ tabId: str, widgetId: text }, ['widgetId']),
    riskTier: 'write',
    approvalReason: 'This removes one widget from the dashboard.'
  },
  delete_dashboard: {
    domain: 'dashboard',
    params: obj({ tabId: str }),
    riskTier: 'destructive',
    approvalReason: 'This permanently deletes the entire dashboard and every widget on it.'
  }
};

export const dashboardAiDomain = {
  id: 'dashboard',
  label: 'Dashboards',
  description: 'Create dashboards and add, update, or delete chart widgets.'
} as const;

/** Max dashboard widgets sent as full JSON in context. */
const MAX_DASHBOARD_WIDGETS = 8;
/** Max chars of a widget's SQL shown in the dashboard widget context dump. */
const MAX_CONTEXT_WIDGET_SQL_CHARS = 160;

/**
 * Shrink a dashboard widget for the per-turn context dump: collapse/truncate
 * its SQL (multi-line formatted queries cost real tokens for no benefit here)
 * and drop empty/default fields (`transformations: []`, `variables: []`,
 * `refreshInterval: "off"`) that add JSON noise without telling the model
 * anything. Everything else — including the full `options`/`fieldConfig` the
 * model needs to reason about current styling — passes through unchanged.
 */
function compactWidgetForContext(widget: Record<string, unknown>): Record<string, unknown> {
  const compact: Record<string, unknown> = { ...widget };
  const sql = compact.sql;
  if (typeof sql === 'string') {
    const collapsed = sql.replace(/\s+/g, ' ').trim();
    compact.sql =
      collapsed.length > MAX_CONTEXT_WIDGET_SQL_CHARS
        ? `${collapsed.slice(0, MAX_CONTEXT_WIDGET_SQL_CHARS)}…`
        : collapsed;
  }
  if (Array.isArray(compact.transformations) && compact.transformations.length === 0) {
    delete compact.transformations;
  }
  if (Array.isArray(compact.variables) && compact.variables.length === 0) {
    delete compact.variables;
  }
  if (compact.refreshInterval === 'off') delete compact.refreshInterval;
  return compact;
}

/** Dashboard mode: chart widgets, each backed by its own SQL query. */
export const dashboardPromptTool: ExtensionAIPromptTool<AIAppContext, 'dashboard'> = {
  name: 'dashboard',
  domain: 'dashboard',

  describeActions: () =>
    `- Create dashboard: { "type": "create_dashboard", "title": "<title>", "widgets": [ <widget document, see below> ] }\n` +
    `- Add dashboard widgets: { "type": "add_dashboard_widgets", "widgets": [ <widget document, see below> ] }\n` +
    `- Update a dashboard widget: { "type": "update_dashboard_widget", "widgetId": "<widget id>", "config": <partial widget document, only the fields being changed> }\n` +
    `- Delete a dashboard widget: { "type": "delete_dashboard_widget", "widgetId": "<widget id>" }\n` +
    `- Delete an entire dashboard: { "type": "delete_dashboard" } — destructive, only on explicit request.\n` +
    `All four above take an optional "tabId" that defaults to the active dashboard tab.\n\n` +
    `Dashboard widget document shape:\n` +
    `Widgets are the real document Darang stores. When a dashboard is active, its current widgets appear in <workspace> in this exact JSON shape — read them before changing anything. Write back the same shape: "widgets" for create_dashboard/add_dashboard_widgets, "config" for update_dashboard_widget (only the fields being changed — "options"/"fieldConfig" are merged onto the widget's current values, so you never resend unrelated styling).\n` +
    `Never write "connectionId" or "database" on a widget unless you copied the exact value from the workspace context: a new widget without them gets the dashboard's connection, a changed one keeps its own, and an invented id is ignored.\n` +
    `Example: {"title":"Total Revenue","type":"stat","sql":"SELECT SUM(quantity*price) AS total_revenue FROM order_items","w":4,"h":3,"valueColumn":"total_revenue","options":{"statCalc":"last","statValueFormat":"currency","statPrefix":"$","statColorMode":"value"},"fieldConfig":{"defaults":{"thresholds":{"mode":"absolute","steps":[{"value":null,"color":"var(--color-accent)"},{"value":80,"color":"var(--color-warning)"}]}}}}\n` +
    `Axis charts (line/bar/column/area/scatter/etc) use "xAxisColumn" + "yAxisColumns" (category/time column + one or more numeric series); pie/doughnut/funnel/treemap/stat use "labelColumn"/"valueColumn" instead; statetimeline/statushistory use "xAxisColumn" (time) + "yAxisColumns" (one row per state column). Omit "x"/"y" to auto-place the widget in the next free grid slot — Darang packs widgets left-to-right, top-to-bottom automatically, never overlapping. Only set "x"/"y" for an exact custom layout, e.g. when the user asks you to rearrange an existing dashboard.\n` +
    `Only use "options"/"fieldConfig" keys you've seen on an existing widget, or from: "colorPalette", "showLegend", "smooth", "area", "stacked", "showGrid", "logScale", "backgroundColor", "borderColor", "textColor", "fontFamily", "statCalc", "statColorMode", "statValueFormat", "statPrefix", "statSuffix", "statFontSize", "statSubtitle", "statShowDelta", "sparklineMode", "thresholdsStyle" ("off"|"line"|"dashed"|"area"|"line+area"), "valueCalc", "markdownText" (the Markdown of a "text" widget, which then needs no sql); fieldConfig.defaults may also hold "mappings": [{"type":"value","value":"0","text":"Down","color":"red"}] (types value/range/regex/special). Only set keys the user is actually asking to change.\n` +
    `Chart types: "auto", "line", "smoothline", "area", "stackedarea", "column", "stackedcolumn", "bar", "stackedbar", "pie", "doughnut", "timeseries", "heatmap", "histogram", "scatter", "stat", "gauge", "bargauge", "table", "logs", "text", "radar", "funnel", "treemap", "candlestick", "statetimeline", "statushistory". Prefer "auto" unless the user names one.\n` +
    `Widget ids for update_dashboard_widget/delete_dashboard_widget come from the "Dashboard widgets" list in <workspace> — never guess one; match informally-named widgets (e.g. "the revenue chart") against that list.\n`,

  buildContextLines: appContext => {
    const tab = appContext.activeTab;
    if (!tab?.isDashboardTab && tab?.documentKind !== 'dashboard') return [];

    const lines: string[] = [
      `(Omit "tabId" on dashboard actions — it defaults to this active tab.)`
    ];

    const widgets = tab.dashboardWidgets;
    if (!widgets) return lines;

    if (widgets.length === 0) {
      lines.push('Dashboard widgets: (none yet)');
      return lines;
    }

    const shown = widgets.slice(0, MAX_DASHBOARD_WIDGETS);
    lines.push(
      `Dashboard widgets (${widgets.length}) — real widget document JSON, same shape you write back:`
    );
    shown.forEach(w => lines.push(`  ${JSON.stringify(compactWidgetForContext(w))}`));
    if (widgets.length > shown.length) {
      lines.push(`  ...(${widgets.length - shown.length} more widgets omitted)`);
    }
    return lines;
  }
};

export const dashboardAiContribution: ExtensionAiContribution<
  AIAppContext,
  'dashboard',
  DashboardAction['type']
> = {
  domain: dashboardAiDomain,
  actions: dashboardActionCatalog,
  promptTool: dashboardPromptTool
};
