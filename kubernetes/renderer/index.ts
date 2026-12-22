import { createElement, lazy, type ComponentType, type ReactNode } from 'react';
import {
  FilePlus,
  FileText,
  Gauge,
  GitCompare,
  Layers,
  ListTree,
  Network,
  Package,
  ShieldCheck,
  SquareTerminal,
  type LucideIcon
} from 'lucide-react';
import { defineRendererExtension } from '@host/renderer/define';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { manifest } from '../manifest';
import { guardKubeStreamClose } from './kubeCloseGuard';
import { unsavedKubeEdits } from './kubeEditDraft.store';
import { ReachabilityEffect } from './ReachabilityEffect';
import { KubeKindIcon, KubeResourcesIcon } from './kubeIcons';
import {
  kubeSectionKey,
  kubeTabOf,
  type KubeTab,
  type KubeTabKind,
  type KubeToolId
} from './kubeTabModel';
import { KubeStatusBar } from './components/KubeStatusBar';
import type { KindRendererPack } from '@host/renderer/kindPacks';
import { kubeKindCore } from '../shared/kindCore';
import { kubeConnectionInput } from './connection/kubeConnectionInput';
import { kubeConnectionKind } from './connection/kubeConnectionKind';
import { kubeTunnelSource } from './connection/kubeTunnelSource';
import { kubeKindItems } from './kubeKindItems';
import { kubeHomeResource } from './home/kubeHomeResource';
import { kubeSidebarSection } from './kubeSidebarSection';
import { kubeLauncherKind } from './launcher/kubeLauncherKind';
import { kubeMetricsSettingsPage } from './kubeMetricsSettingsPage';
import {
  migrateList,
  migrateLogs,
  migrateObject,
  migrateOverview,
  migrateTool,
  SESSION_TOOLS
} from './kubeTabMigration';

interface KubePaneProps {
  tab: KubeTab;
  isActive: boolean;
}

/**
 * A Kubernetes tab's view: its pane, given the tab under the names it was written with, inside the wrapper every cluster tab
 * has (the reachability banner, and the cluster told it is on screen).
 */
function kubeTabView<K extends KubeTabKind>(
  kind: K,
  load: () => Promise<ComponentType<KubePaneProps>>
) {
  return lazy(async () => {
    const [Pane, { KubeTabWrapper }] = await Promise.all([
      load(),
      import('./components/KubeTabWrapper')
    ]);
    function KubeTabView(props: TabViewProps<K>) {
      const tab = kubeTabOf({
        tabId: props.tabId,
        title: props.title ?? '',
        kind,
        payload: props.payload
      } as Parameters<typeof kubeTabOf>[0]);
      if (!tab) return null;
      return createElement(
        KubeTabWrapper,
        { tab, isActive: props.isActive },
        createElement(Pane, { tab, isActive: props.isActive })
      );
    }
    return { default: KubeTabView };
  });
}

const ResourcesView = kubeTabView('kube-resources', () =>
  import('./components/KubeResourcesTab').then(m => m.KubeResourcesTab)
);
const OverviewView = kubeTabView('kube-overview', () =>
  import('./components/KubeOverviewTab').then(m => m.KubeOverviewTab)
);
const ListView = kubeTabView('kube-list', () =>
  import('./components/KubeListTab').then(m => m.KubeListTab)
);
const ObjectView = kubeTabView('kube-object', () =>
  import('./components/KubeObjectTab').then(m => m.KubeObjectTab)
);
const LogsView = kubeTabView('kube-logs', () =>
  import('./components/KubeLogsTab').then(m => m.KubeLogsTab)
);
const ShellView = kubeTabView('kube-shell', () =>
  import('./components/KubeShellTab').then(m => m.KubeShellTab)
);
const ToolView = kubeTabView('kube-tool', () =>
  import('./components/KubeToolTab').then(m => m.KubeToolTab)
);

const icon = (Icon: LucideIcon, color = 'text-accent'): ReactNode =>
  createElement(Icon, { className: color, size: 14 });

/** The icon of each cluster tool in the tab strip. */
const TOOL_ICON: Record<KubeToolId, LucideIcon> = {
  rbac: ShieldCheck,
  forwards: Network,
  helm: Package,
  create: FilePlus,
  kubectl: SquareTerminal,
  'multi-list': ListTree,
  compare: GitCompare,
  'merged-logs': FileText,
  applications: ListTree,
  application: Layers,
  terminal: SquareTerminal
};

/** Tools that hold something live a remount would lose: listening forwards, a running command, a following log, a shell. */
const LIVE_TOOLS: ReadonlySet<KubeToolId> = new Set([
  'forwards',
  'kubectl',
  'merged-logs',
  'terminal'
]);
// Every cluster tab is listed under its cluster and never shows a database's console or status.
const shared = {
  hidesDatabaseConsole: true,
  sectionKey: (payload: { clusterId: string }) => kubeSectionKey(payload.clusterId),
  statusBar: KubeStatusBar
} as const;

/** Kubernetes clusters in the renderer: every surface the kind adds. */
export const kubernetesRendererPack: KindRendererPack = {
  core: kubeKindCore,
  input: kubeConnectionInput,
  connectionKind: kubeConnectionKind,
  items: kubeKindItems,
  homeResource: kubeHomeResource,
  sidebarSection: kubeSidebarSection,
  launcher: kubeLauncherKind,
  tunnelSource: kubeTunnelSource,
  settingsPages: [kubeMetricsSettingsPage],
  appWindows: {}
};

export const kubernetesRenderer = defineRendererExtension({
  kind: 'connection-kind',
  manifest,
  pack: kubernetesRendererPack,
  activate(ctx) {
    ctx.tabKinds.register({
      id: 'kube-resources',
      title: 'Resources',
      component: ResourcesView,
      // Its tree is cheap to keep and costly to rebuild from the API.
      pinned: true,
      sticky: true,
      icon: () => icon(KubeResourcesIcon),
      ...shared
    });
    ctx.tabKinds.register({
      id: 'kube-overview',
      title: 'Overview',
      component: OverviewView,
      persisted: true,
      icon: () => icon(Gauge),
      ...shared,
      migrateV1: migrateOverview
    });
    ctx.tabKinds.register({
      id: 'kube-list',
      title: 'List',
      component: ListView,
      persisted: true,
      icon: () => icon(ListTree),
      ...shared,
      migrateV1: migrateList
    });
    ctx.tabKinds.register({
      id: 'kube-object',
      title: 'Object',
      component: ObjectView,
      persisted: true,
      icon: ({ object }) =>
        createElement(KubeKindIcon, {
          kind: object.kind,
          group: object.group,
          className: 'text-accent',
          size: 14
        }),
      ...shared,
      migrateV1: migrateObject,
      unsavedEdits: {
        count: unsavedKubeEdits,
        describe: n =>
          `${n} unsaved edit${n === 1 ? '' : 's'} to an object (never applied to the cluster)`
      }
    });
    ctx.tabKinds.register({
      id: 'kube-logs',
      title: 'Logs',
      component: LogsView,
      persisted: true,
      // A running log: a remount would lose what has scrolled by.
      pinned: true,
      icon: () => icon(FileText),
      ...shared,
      migrateV1: migrateLogs
    });
    ctx.tabKinds.register({
      id: 'kube-shell',
      title: 'Shell',
      component: ShellView,
      // A live session, never saved (a restart must not reopen a shell on a production cluster by itself), and kept mounted.
      pinned: true,
      icon: () => icon(SquareTerminal, 'text-success'),
      ...shared
    });
    ctx.tabKinds.register({
      id: 'kube-tool',
      title: 'Tool',
      component: ToolView,
      persisted: ({ tool }) => !SESSION_TOOLS.has(tool),
      pinned: ({ tool }) => LIVE_TOOLS.has(tool),
      icon: ({ tool }) =>
        icon(TOOL_ICON[tool], tool === 'terminal' ? 'text-success' : 'text-accent'),
      ...shared,
      migrateV1: migrateTool
    });
    ctx.aiActions.register('open_kube', {
      describe: action => `Open Kubernetes ${action.page}`,
      // It reaches host stores, which do not load in plain Node.
      run: async action => (await import('./kubeAiActions')).runOpenKube(action)
    });
    ctx.appEffects.register(ReachabilityEffect);
    ctx.tabs.guardClose((closing, proceed) =>
      guardKubeStreamClose(
        closing.flatMap(ref => kubeTabOf(ref) ?? []),
        proceed
      )
    );
  }
});
