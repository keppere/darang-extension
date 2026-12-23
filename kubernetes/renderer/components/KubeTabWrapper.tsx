import type { ReactNode } from 'react';
import type { KubeTab } from '../kubeTabs';
import { useReportKubeVisible } from '../useReportKubeVisible';
import { KubeReachabilityBanner } from './KubeReachabilityBanner';

export interface KubeTabWrapperProps {
  tab: KubeTab;
  /** Whether the tab is the one on screen: hot tabs stay mounted behind it. */
  isActive?: boolean;
  children?: ReactNode;
}

/**
 * Wraps every Kubernetes tab (overview, lists, object pages, tools, logs, shells).
 * - Reports window visibility and mounts to main process via `useReportKubeVisible`
 * - Renders `KubeReachabilityBanner` at the top when the cluster is not reachable
 */
export function KubeTabWrapper({ tab, isActive = true, children }: KubeTabWrapperProps) {
  useReportKubeVisible(isActive ? tab.kubeClusterId : undefined);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      <KubeReachabilityBanner clusterId={tab.kubeClusterId} />
      <div className="relative flex min-h-0 w-full flex-1 flex-col overflow-hidden">{children}</div>
    </div>
  );
}
