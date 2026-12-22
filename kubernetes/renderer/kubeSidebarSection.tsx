import type { SidebarSectionDef } from '@host/renderer/sidebarSections';
import { browseItemInLauncher } from '@host/renderer/launcherApps';
import { focusTab } from '@host/renderer/tabs';
import { editSavedConnection } from '@host/renderer/uiState';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';
import { closeKubeCluster } from './closeKubeCluster';
import { useKubeStore } from './kube.store';
import { KubeClusterIcon, KubeResourcesIcon } from './kubeIcons';
import { ensureKubeResourcesTab, kubeSectionKey } from './kubeTabs';
import { openKubeCluster } from './openKubeCluster';
import {
  openKubeCreate,
  openKubeForwards,
  openKubeHelm,
  openKubeKubectl,
  openKubeRbac,
  openKubeTerminal
} from './openKubeTool';

const log = rootLog.child('kube-sidebar');

function SectionIcon({ width, height }: { width?: number; height?: number }) {
  return <KubeClusterIcon size={width ?? height} className="text-accent" />;
}

/** One cluster in the sidebar, with every tab open on it beneath; closing it closes them all and disconnects. */
export const kubeSidebarSection: SidebarSectionDef = {
  prefix: kubeSectionKey(''),
  kindLabel: 'Kubernetes cluster',
  closeLabel: 'this cluster',
  useHeader: clusterId => {
    const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
    const status = useKubeStore(s => s.connections[clusterId]?.state ?? 'disconnected');
    return {
      name: cluster?.name ?? 'Cluster',
      detail: cluster?.defaultNamespace ?? '',
      hint: cluster?.serverUrl ?? '',
      environment: cluster?.environment,
      status,
      Icon: SectionIcon,
      // Its menu holds Close, which must be there for a cluster deleted with tabs still open.
      exists: true
    };
  },
  openItems: clusterId => [
    { label: 'Overview', onClick: () => void openKubeCluster(clusterId) },
    { label: 'Resources', onClick: () => focusTab(ensureKubeResourcesTab(clusterId)) },
    {
      label: 'Browse in the launcher',
      onClick: () => browseItemInLauncher({ kind: 'kubernetes', id: clusterId })
    },
    { divider: true },
    { label: 'Create objects…', onClick: () => openKubeCreate(clusterId) },
    { label: 'Helm releases', onClick: () => openKubeHelm(clusterId) },
    { label: 'Access (RBAC)', onClick: () => openKubeRbac(clusterId) },
    { label: 'Forward ports', onClick: () => openKubeForwards(clusterId) },
    { label: 'kubectl', onClick: () => openKubeKubectl(clusterId) },
    { label: 'Terminal', onClick: () => openKubeTerminal(clusterId) }
  ],
  menuItems: clusterId => [
    {
      label: 'Refresh resources',
      onClick: () =>
        void bestEffort(
          useKubeStore.getState().refresh(clusterId),
          'refresh cluster resources',
          log
        )
    },
    { divider: true },
    { label: 'Edit cluster…', onClick: () => editSavedConnection(clusterId) }
  ],
  headerAction: (clusterId, name) => ({
    title: `Browse ${name}`,
    ariaLabel: `Browse the resources of ${name}`,
    icon: <KubeResourcesIcon size={14} />,
    run: () => browseItemInLauncher({ kind: 'kubernetes', id: clusterId })
  }),
  close: closeKubeCluster,
  ensureOwnTab: clusterId => void ensureKubeResourcesTab(clusterId)
};
