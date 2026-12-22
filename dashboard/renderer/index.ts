import { createElement, lazy } from 'react';
import { DashboardIcon } from '@ext/dashboard/renderer/DashboardIcon';
import { defineRendererExtension } from '@host/renderer/define';
import type { AppEffectProps } from '@host/renderer/appEffects';
import type { RendererContext } from '@host/renderer/lifecycle';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { validateDashboardJson } from '@ext/dashboard/shared/dashboardSerialization';
import { useDashboardStore } from '@ext/dashboard/renderer/dashboard.store';
import { manifest } from '../manifest';
import { dashboardShared } from '../shared';

declare module '@host/renderer/tabKinds' {
  interface TabPayloads {
    dashboard: { docId?: string; filePath?: string; mode?: 'view' | 'edit' };
  }
}

const DashboardExtensionTab = lazy(() =>
  import('@ext/dashboard/renderer/DashboardEditor').then(m => {
    const Inner = m.DashboardEditor;
    function DashboardTabWrapper({ tabId }: TabViewProps<'dashboard'>) {
      return createElement(Inner, { tabId });
    }
    return { default: DashboardTabWrapper };
  })
);

const VisualizePreviewModalLazy = lazy(() =>
  import('@ext/dashboard/renderer/bridge/VisualizePreviewModal').then(m => ({
    default: m.VisualizePreviewModal
  }))
);

const DashboardInitializerEffect = lazy(() =>
  import('@ext/dashboard/renderer/useDashboardInitializer').then(m => {
    function DashboardInit({ authInitialized }: AppEffectProps) {
      m.useDashboardInitializer(authInitialized);
      return null;
    }
    return { default: DashboardInit };
  })
);

function findWidgetTitle(widgetId: string): string | undefined {
  const dashboards = useDashboardStore.getState().dashboards;
  for (const doc of Object.values(dashboards)) {
    const widget = doc?.widgets.find(w => w.id === widgetId);
    if (widget) return widget.title;
  }
  return undefined;
}

function registerDashboardTabKind(ctx: RendererContext): void {
  ctx.tabKinds.register({
    id: 'dashboard',
    title: 'Untitled Dashboard',
    component: DashboardExtensionTab,
    icon: () =>
      createElement(DashboardIcon, {
        width: 14,
        height: 14,
        strokeWidth: 2,
        className: 'text-warning'
      }),
    pinned: true,
    persisted: true,
    // A dashboard saves only on Save, so closing it would drop the edits without a word (UAT H-1).
    unsavedEdits: {
      count: tabId => (useDashboardStore.getState().isDirty(tabId) ? 1 : 0),
      describe: () => 'unsaved changes to the dashboard'
    },
    migrateV1(raw) {
      if (raw.isDashboardTab !== true) return undefined;
      const docId =
        typeof raw.cloudDocumentId === 'string' && raw.cloudDocumentId
          ? raw.cloudDocumentId
          : undefined;
      const filePath = typeof raw.filePath === 'string' && raw.filePath ? raw.filePath : undefined;
      const mode =
        raw.dashboardMode === 'view' || raw.dashboardMode === 'edit'
          ? raw.dashboardMode
          : undefined;
      return {
        ...(docId ? { docId } : {}),
        ...(filePath ? { filePath } : {}),
        ...(mode ? { mode } : {})
      };
    }
  });
}

function registerDashboardDocumentKind(ctx: RendererContext): void {
  ctx.documentKinds.register({
    id: 'dashboard',
    tabKind: 'dashboard',
    createTabPayload: (docId, mode) => ({ docId, mode: mode ?? 'view' }),
    withMode: (payload, mode) => ({ ...payload, mode }),
    docIdFromPayload: payload => payload.docId || undefined,
    filePathFromPayload: payload => payload.filePath || undefined,
    icon: props =>
      createElement(DashboardIcon, {
        className: props?.className,
        width: props?.width ?? 13,
        height: props?.height ?? 13,
        strokeWidth: 2
      }),
    autosaves: false,
    supportsManualSave: true,
    initialCreateMode: 'edit',
    readForAi: true,
    isDirty: tabId => useDashboardStore.getState().isDirty(tabId),
    subscribeDirty: listener => useDashboardStore.subscribe(listener),
    async save(tabId) {
      const { saveDashboardTab } = await import('@ext/dashboard/renderer/dashboardPersistence');
      await saveDashboardTab(tabId, false);
    },
    async saveAs(tabId) {
      const { saveDashboardTab } = await import('@ext/dashboard/renderer/dashboardPersistence');
      await saveDashboardTab(tabId, true);
    },
    async discardFromSaved(tabId, savedContent, source, context) {
      const { discardDashboardFromSaved } =
        await import('@ext/dashboard/renderer/dashboardPersistence');
      await discardDashboardFromSaved(tabId, savedContent, source, context);
    },
    onOpenedFromCloud(tabId, _title, content) {
      if (content === null || content === undefined) {
        useDashboardStore
          .getState()
          .setLoadError(tabId, 'The cloud copy of this dashboard has no content.');
        return;
      }
      const validation = validateDashboardJson(content || '{"widgets":[]}', 'cloud');
      if (validation.ok) {
        useDashboardStore.getState().loadDashboard(tabId, validation.doc);
      } else {
        ctx.log.error('Failed to open cloud dashboard', validation.error, { tabId });
        useDashboardStore.getState().setLoadError(tabId, validation.error);
      }
    },
    onDeleted(tabId) {
      useDashboardStore.getState().removeDashboard(tabId);
    },
    fileMenuActions(docId, docName, host) {
      return [
        {
          label: 'Edit Dashboard',
          iconKind: 'edit',
          onClick() {
            const existing = host.getDocuments().find(d => d.id === docId);
            if (existing) {
              host.openCloudTab(docId, existing.name, 'dashboard', existing.content, {
                connectionId: existing.connectionId,
                database: existing.database,
                mode: 'edit'
              });
              return;
            }
            void host
              .loadDocuments()
              .catch(() => undefined)
              .then(() => {
                const doc = host.getDocuments().find(d => d.id === docId);
                host.openCloudTab(docId, doc?.name ?? docName, 'dashboard', doc?.content ?? '', {
                  connectionId: doc?.connectionId,
                  database: doc?.database,
                  mode: 'edit'
                });
              });
          }
        }
      ];
    },
    aiConnectionIds(tabId) {
      const doc = useDashboardStore.getState().getDocument(tabId);
      if (!doc) return [];
      const ids = [
        doc.metadata.defaultConnectionId,
        ...doc.widgets.map(w => w.connectionId)
      ].filter((id): id is string => Boolean(id));
      return [...new Set(ids)];
    },
    readAiTabWidgets(tabId, domainEnabled) {
      const doc = useDashboardStore.getState().getDocument(tabId);
      if (!doc) return {};
      return {
        defaultConnectionId: doc.metadata.defaultConnectionId,
        ...(domainEnabled
          ? {
              widgets: doc.widgets.map(w => ({
                ...w
              }))
            }
          : {})
      };
    },
    getRunnableItems(tabId, widgetId) {
      const doc = useDashboardStore.getState().dashboards[tabId];
      if (!doc) return [];
      return doc.widgets
        .filter(w => w.sql?.trim() && (widgetId === undefined || w.id === widgetId))
        .map(w => ({
          sql: w.sql ?? '',
          connectionId: w.connectionId || doc.metadata?.defaultConnectionId,
          mode: w.queryMode === 'esql' ? ('esql' as const) : ('sql' as const)
        }));
    },
    async refresh(tabId, widgetId) {
      const { refreshDashboard, refreshDashboardWidget } =
        await import('@ext/dashboard/renderer/dashboardRun');
      if (widgetId) {
        return refreshDashboardWidget(tabId, widgetId);
      }
      const summary = await refreshDashboard(tabId);
      if (summary.error) return { ok: false, error: summary.error };
      const failed = summary.widgets.filter(w => !w.ok);
      if (failed.length > 0) {
        return {
          ok: false,
          error: `${failed.length} of ${summary.widgets.length} widgets failed: ${failed[0].error ?? 'unknown error'}`
        };
      }
      return { ok: true, itemCount: summary.widgets.length };
    }
  });
}

function registerDashboardAiActions(ctx: RendererContext): void {
  ctx.aiActions.register('create_dashboard', {
    describe: action => (action.title ? `Create Dashboard: ${action.title}` : 'Create Dashboard'),
    sqlThatWillRun: action => action.widgets.map(w => w.sql).filter(Boolean),
    run: async (action, runCtx) => {
      const { createDashboardAiHandler } =
        await import('@ext/dashboard/renderer/dashboardAiActions');
      return createDashboardAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('add_dashboard_widgets', {
    describe: () => 'Add Widgets',
    sqlThatWillRun: action => action.widgets.map(w => w.sql).filter(Boolean),
    run: async (action, runCtx) => {
      const { addDashboardWidgetsAiHandler } =
        await import('@ext/dashboard/renderer/dashboardAiActions');
      return addDashboardWidgetsAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('update_dashboard_widget', {
    describe: action => {
      const title = action.config?.title ?? findWidgetTitle(action.widgetId);
      return title ? `Update Widget: ${title}` : 'Update Widget';
    },
    sqlThatWillRun: action => (action.config.sql ? [action.config.sql] : []),
    run: async (action, runCtx) => {
      const { updateDashboardWidgetAiHandler } =
        await import('@ext/dashboard/renderer/dashboardAiActions');
      return updateDashboardWidgetAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('delete_dashboard_widget', {
    describe: action => {
      const title = findWidgetTitle(action.widgetId);
      return title ? `Delete Widget: ${title}` : 'Delete Widget';
    },
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { deleteDashboardWidgetAiHandler } =
        await import('@ext/dashboard/renderer/dashboardAiActions');
      return deleteDashboardWidgetAiHandler.run(action, runCtx);
    }
  });
  ctx.aiActions.register('delete_dashboard', {
    describe: () => 'Delete Dashboard',
    sqlThatWillRun: () => [],
    run: async (action, runCtx) => {
      const { deleteDashboardAiHandler } =
        await import('@ext/dashboard/renderer/dashboardAiActions');
      return deleteDashboardAiHandler.run(action, runCtx);
    }
  });
}

export const dashboardRenderer = defineRendererExtension({
  kind: 'feature',
  manifest,
  shared: dashboardShared,
  activate(ctx) {
    registerDashboardTabKind(ctx);
    registerDashboardDocumentKind(ctx);
    ctx.appEffects.register(DashboardInitializerEffect);
    ctx.resultVisualizer?.register(VisualizePreviewModalLazy);
    registerDashboardAiActions(ctx);

    ctx.menuActions.register('new-dashboard', async () => {
      const [
        { openHostExtensionTab, updateHostTabConnectionAndDatabase },
        { getHostActiveConnection }
      ] = await Promise.all([
        import('@host/renderer/cloudDocuments'),
        import('@host/renderer/query')
      ]);
      const { connectionId, database } = getHostActiveConnection();
      const tabId = openHostExtensionTab(
        'dashboard',
        { mode: 'edit' },
        { title: 'Untitled Dashboard' }
      );
      if (connectionId) {
        updateHostTabConnectionAndDatabase(tabId, connectionId, database || '');
      }
      useDashboardStore
        .getState()
        .createDashboard(tabId, connectionId || undefined, database || undefined);
    });
  }
});
