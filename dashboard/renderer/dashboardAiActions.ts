import type {
  AIDashboardWidget,
  AIDashboardWidgetInput,
  DashboardAction
} from '@ext/dashboard/shared/ai';
import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';
import { startingSource } from '@ext/dashboard/renderer/widgetSource';
import { dashboardTabDocId } from '@ext/dashboard/renderer/dashboardTabRef';
import type { DashboardWidget } from '@shared/types/query.types';
import type {
  AiActionHandler,
  ExtensionAiOutcome,
  ExtensionAiRunContext
} from '@host/renderer/aiActions';
import { getHostConnection } from '@host/renderer/query';

function buildWidgetConfig(
  spec: Partial<AIDashboardWidget>,
  existing?: DashboardWidget
): Partial<DashboardWidget> {
  const config: Partial<DashboardWidget> = { ...spec };
  // A query for a widget that took its rows from an extension replaces that.
  if (spec.sql?.trim() && existing?.source) {
    config.source = undefined;
    config.output = undefined;
    config.error = undefined;
  }
  if (spec.connectionId && spec.connectionId !== existing?.connectionId) {
    // The database of the connection it replaces does not belong to the new one.
    config.database = spec.database;
  }
  if (spec.options) {
    config.options = { ...(existing?.options || {}), ...spec.options };
  }
  if (spec.fieldConfig) {
    config.fieldConfig = {
      ...(existing?.fieldConfig || {}),
      ...spec.fieldConfig,
      defaults: {
        ...(existing?.fieldConfig?.defaults || {}),
        ...(spec.fieldConfig.defaults || {})
      }
    };
  }
  return config;
}

/**
 * Keep a `connectionId` only when it names a saved connection (and its `database` with it);
 * otherwise drop both, so a new widget gets the dashboard's starting source and an updated one keeps its own.
 */
export function withKnownConnection<T extends { connectionId?: string; database?: string }>(
  spec: T
): T {
  if (spec.connectionId === undefined && spec.database === undefined) return spec;
  if (spec.connectionId && getHostConnection(spec.connectionId)) return spec;
  const { connectionId: _connectionId, database: _database, ...rest } = spec;
  return rest as T;
}

/** A widget the assistant adds, with the connection and database it will run on. */
function withSource(spec: AIDashboardWidgetInput, tabId: string): AIDashboardWidgetInput {
  const known = withKnownConnection(spec);
  const start = startingSource(useDashboardStore.getState().dashboards[tabId]);
  if (!known.connectionId) return { ...known, ...start };
  if (known.database || known.connectionId !== start.connectionId) return known;
  return { ...known, database: start.database };
}

function findWidgetTitle(widgetId: string): string | undefined {
  const dashboards = useDashboardStore.getState().dashboards;
  for (const doc of Object.values(dashboards)) {
    const widget = doc?.widgets.find(w => w.id === widgetId);
    if (widget) return widget.title;
  }
  return undefined;
}

export async function runDashboardAiAction(
  action: DashboardAction,
  ctx: ExtensionAiRunContext
): Promise<ExtensionAiOutcome> {
  const {
    closeHostTab,
    deleteHostCloudDocument,
    getHostDocumentTab,
    getHostTabs,
    openHostExtensionTab
  } = await import('@host/renderer/cloudDocuments');
  const dashboardStore = useDashboardStore.getState();

  const resolveDashboardTabId = (candidate: string | undefined): string | undefined => {
    const tabs = getHostTabs();
    const isDash = (t: { extension?: { kind: string } }) => t.extension?.kind === 'dashboard';
    if (candidate && tabs.some(t => t.id === candidate && isDash(t))) return candidate;
    if (ctx.activeTab && tabs.some(t => t.id === ctx.activeTab!.id && isDash(t))) {
      return ctx.activeTab.id;
    }
    return tabs.find(isDash)?.id;
  };

  switch (action.type) {
    case 'create_dashboard': {
      const tabId = openHostExtensionTab(
        'dashboard',
        { mode: 'edit' },
        { title: action.title || 'AI Dashboard' }
      );
      dashboardStore.createDashboard(tabId, ctx.connId, ctx.db);
      const widgetIds = (action.widgets || []).map(widget =>
        dashboardStore.addWidgetFromSource(tabId, withSource(widget, tabId))
      );
      return { tabId, widgetIds };
    }

    case 'add_dashboard_widgets': {
      let targetTabId = action.tabId || ctx.activeTab?.id;
      const targetTab = getHostTabs().find(t => t.id === targetTabId);

      if (!targetTab || targetTab.extension?.kind !== 'dashboard') {
        targetTabId = openHostExtensionTab(
          'dashboard',
          { mode: 'edit' },
          { title: 'AI Dashboard' }
        );
        dashboardStore.createDashboard(targetTabId, ctx.connId, ctx.db);
      }

      const widgetIds = (action.widgets || []).map(widget =>
        dashboardStore.addWidgetFromSource(targetTabId!, withSource(widget, targetTabId!))
      );
      return { tabId: targetTabId!, widgetIds };
    }

    case 'update_dashboard_widget': {
      const tabId = resolveDashboardTabId(action.tabId);
      if (!tabId) throw new Error('No dashboard tab is open to update a widget on.');
      const currentDoc = useDashboardStore.getState().dashboards[tabId];
      const existing = currentDoc?.widgets.find(w => w.id === action.widgetId);
      if (!existing) {
        throw new Error(
          `Widget "${action.widgetId}" was not found on this dashboard — it may have been renamed, deleted, or the id was guessed instead of copied from the current widget list. Ask the assistant to re-check the widgets and try again.`
        );
      }
      dashboardStore.updateWidgetConfig(
        tabId,
        action.widgetId,
        buildWidgetConfig(withKnownConnection(action.config), existing)
      );
      return { tabId, widgetId: action.widgetId };
    }

    case 'delete_dashboard_widget': {
      const tabId = resolveDashboardTabId(action.tabId);
      if (!tabId) throw new Error('No dashboard tab is open to delete a widget from.');
      const currentDoc = useDashboardStore.getState().dashboards[tabId];
      const existing = currentDoc?.widgets.find(w => w.id === action.widgetId);
      if (!existing) {
        throw new Error(`Widget "${action.widgetId}" was not found on this dashboard.`);
      }
      dashboardStore.deleteWidget(tabId, action.widgetId);
      return;
    }

    case 'delete_dashboard': {
      const tabId = resolveDashboardTabId(action.tabId);
      if (!tabId) throw new Error('No dashboard tab is open to delete.');
      const { waitForDashboardWrites } = await import('@ext/dashboard/renderer/dashboardAutosave');
      // A new dashboard may just be getting its document, which would outlive the tab.
      await waitForDashboardWrites(tabId);
      const docId = dashboardTabDocId(getHostDocumentTab(tabId));
      if (docId) {
        await deleteHostCloudDocument(docId);
        return;
      }
      dashboardStore.removeDashboard(tabId);
      closeHostTab(tabId);
      return;
    }

    default:
      return action satisfies never;
  }
}

export const createDashboardAiHandler: AiActionHandler<'create_dashboard'> = {
  describe: action => (action.title ? `Create Dashboard: ${action.title}` : 'Create Dashboard'),
  sqlThatWillRun: action => action.widgets.map(w => w.sql).filter(Boolean),
  run: (action, ctx) => runDashboardAiAction(action, ctx)
};

export const addDashboardWidgetsAiHandler: AiActionHandler<'add_dashboard_widgets'> = {
  describe: () => 'Add Widgets',
  sqlThatWillRun: action => action.widgets.map(w => w.sql).filter(Boolean),
  run: (action, ctx) => runDashboardAiAction(action, ctx)
};

export const updateDashboardWidgetAiHandler: AiActionHandler<'update_dashboard_widget'> = {
  describe: action => {
    const title = action.config?.title ?? findWidgetTitle(action.widgetId);
    return title ? `Update Widget: ${title}` : 'Update Widget';
  },
  sqlThatWillRun: action => (action.config.sql ? [action.config.sql] : []),
  run: (action, ctx) => runDashboardAiAction(action, ctx)
};

export const deleteDashboardWidgetAiHandler: AiActionHandler<'delete_dashboard_widget'> = {
  describe: action => {
    const title = findWidgetTitle(action.widgetId);
    return title ? `Delete Widget: ${title}` : 'Delete Widget';
  },
  sqlThatWillRun: () => [],
  run: (action, ctx) => runDashboardAiAction(action, ctx)
};

export const deleteDashboardAiHandler: AiActionHandler<'delete_dashboard'> = {
  describe: () => 'Delete Dashboard',
  sqlThatWillRun: () => [],
  run: (action, ctx) => runDashboardAiAction(action, ctx)
};
