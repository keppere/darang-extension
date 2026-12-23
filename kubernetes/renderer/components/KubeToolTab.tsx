import { lazy, type ComponentType } from 'react';
import type { KubeTab, KubeToolId } from '../kubeTabs';

const lazyTool = (
  load: () => Promise<{ default: ComponentType<{ tab: KubeTab; isActive: boolean }> }>
) => lazy(load);

const TOOLS: Record<KubeToolId, ReturnType<typeof lazyTool>> = {
  rbac: lazyTool(() => import('./KubeRbacTab').then(m => ({ default: m.KubeRbacTab }))),
  forwards: lazyTool(() => import('./KubeForwardsTab').then(m => ({ default: m.KubeForwardsTab }))),
  helm: lazyTool(() => import('./KubeHelmTab').then(m => ({ default: m.KubeHelmTab }))),
  create: lazyTool(() => import('./KubeCreateTab').then(m => ({ default: m.KubeCreateTab }))),
  kubectl: lazyTool(() => import('./KubeKubectlTab').then(m => ({ default: m.KubeKubectlTab }))),
  'multi-list': lazyTool(() =>
    import('./KubeMultiListTab').then(m => ({ default: m.KubeMultiListTab }))
  ),
  compare: lazyTool(() => import('./KubeCompareTab').then(m => ({ default: m.KubeCompareTab }))),
  'merged-logs': lazyTool(() =>
    import('./KubeMergedLogsTab').then(m => ({ default: m.KubeMergedLogsTab }))
  ),
  applications: lazyTool(() =>
    import('./KubeApplicationsTab').then(m => ({ default: m.KubeApplicationsTab }))
  ),
  application: lazyTool(() =>
    import('./KubeApplicationTab').then(m => ({ default: m.KubeApplicationTab }))
  ),
  terminal: lazyTool(() => import('./KubeTerminalTab').then(m => ({ default: m.KubeTerminalTab })))
};

/** The cluster tools that are not a kind, an object or a stream; `tab.kubeTool` says which one this tab is. */
export function KubeToolTab({ tab, isActive }: { tab: KubeTab; isActive: boolean }) {
  const Tool = tab.kubeTool ? TOOLS[tab.kubeTool] : undefined;
  if (!Tool) return null;
  return <Tool tab={tab} isActive={isActive} />;
}
