// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { KubeTab } from '../kubeTabs';
import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';

vi.mock('../kube.api', () => ({
  kubeApi: {
    setVisible: vi.fn().mockResolvedValue(undefined),
    reachabilityGet: vi.fn().mockResolvedValue({ id: 'c1', ok: true, since: 12345 })
  }
}));

import { useKubeStore } from '../kube.store';
import { KubeReachabilityBanner } from './KubeReachabilityBanner';
import { KubeTabWrapper } from './KubeTabWrapper';

const cluster1: KubeClusterConfig = {
  id: 'c1',
  name: 'production-us-east',
  kind: 'kubernetes',
  contextName: 'ctx-prod',
  serverUrl: 'https://10.0.0.1:6443',
  authKind: 'token',
  insecureSkipTlsVerify: false,
  credentialSource: 'sealed',
  readOnly: false
};

const cluster2: KubeClusterConfig = {
  id: 'c2',
  name: 'staging-eu-west',
  kind: 'kubernetes',
  contextName: 'ctx-stage',
  serverUrl: 'https://10.0.0.2:6443',
  authKind: 'token',
  insecureSkipTlsVerify: false,
  credentialSource: 'sealed',
  readOnly: false
};

const listTab = {
  id: 't-list',
  title: 'Pods',
  kubeClusterId: 'c1',
  kubeResource: { group: '', version: 'v1', resource: 'pods' }
} as KubeTab;

const objectTab = {
  id: 't-obj',
  title: 'web-pod',
  kubeClusterId: 'c1',
  kubeObject: { group: '', version: 'v1', resource: 'pods', name: 'web-pod' }
} as KubeTab;

const overviewTab = {
  id: 't-overview',
  title: 'Overview',
  kubeClusterId: 'c1'
} as KubeTab;

const otherClusterTab = {
  id: 't-c2',
  title: 'Pods',
  kubeClusterId: 'c2'
} as KubeTab;

beforeEach(() => {
  useKubeStore.setState({
    clusters: [cluster1, cluster2],
    loaded: true,
    connections: {
      c1: { state: 'connected', serverVersion: 'v1.30.0' },
      c2: { state: 'connected', serverVersion: 'v1.30.0' }
    },
    resources: {},
    scope: {}
  });
});
afterEach(cleanup);

describe('KubeReachabilityBanner', () => {
  it('is hidden when cluster is reachable (ok: true or absent)', () => {
    render(<KubeReachabilityBanner clusterId="c1" />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('renders banner with role="status" and message when cluster is not reachable', () => {
    const since = new Date('2026-11-05T14:02:00Z').getTime();
    const timeStr = new Date(since).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    });

    useKubeStore.getState().setReachability({
      id: 'c1',
      ok: false,
      since,
      error: 'ECONNREFUSED'
    });

    render(<KubeReachabilityBanner clusterId="c1" />);

    const banner = screen.getByRole('status');
    expect(banner).toBeDefined();
    expect(banner.textContent).toContain('production-us-east is not reachable since');
    expect(banner.textContent).toContain(timeStr);
    expect(banner.textContent).toContain('Showing what was last read.');
  });

  it('does not leave "since ." when the time is not known', () => {
    useKubeStore.getState().setReachability({ id: 'c1', ok: false, since: 0 });
    render(<KubeReachabilityBanner clusterId="c1" />);
    const text = screen.getByRole('status').textContent ?? '';
    expect(text).toContain('production-us-east is not reachable. Showing what was last read.');
    expect(text).not.toContain('since');
  });

  it('a tab that is not on screen does not report its cluster as visible', async () => {
    const { kubeApi } = await import('../kube.api');
    const setVisible = vi.mocked(kubeApi.setVisible);
    setVisible.mockClear();
    render(
      <KubeTabWrapper tab={listTab} isActive={false}>
        <div>hot tab</div>
      </KubeTabWrapper>
    );
    expect(setVisible).not.toHaveBeenCalled();
    cleanup();
    render(
      <KubeTabWrapper tab={listTab} isActive>
        <div>shown tab</div>
      </KubeTabWrapper>
    );
    expect(setVisible).toHaveBeenCalledWith('c1', true);
  });

  it('shows on a list tab, an object tab and the Overview of an unreachable cluster', () => {
    const since = new Date('2026-11-05T14:02:00Z').getTime();
    useKubeStore.getState().setReachability({
      id: 'c1',
      ok: false,
      since,
      error: 'connection reset'
    });

    // 1. List tab
    const { unmount: unmountList } = render(
      <KubeTabWrapper tab={listTab}>
        <div data-testid="list-content">List Tab</div>
      </KubeTabWrapper>
    );
    expect(screen.getByRole('status')).toBeDefined();
    expect(screen.getByTestId('list-content')).toBeDefined();
    unmountList();

    // 2. Object tab
    const { unmount: unmountObj } = render(
      <KubeTabWrapper tab={objectTab}>
        <div data-testid="obj-content">Object Tab</div>
      </KubeTabWrapper>
    );
    expect(screen.getByRole('status')).toBeDefined();
    expect(screen.getByTestId('obj-content')).toBeDefined();
    unmountObj();

    // 3. Overview tab
    const { unmount: unmountOverview } = render(
      <KubeTabWrapper tab={overviewTab}>
        <div data-testid="overview-content">Overview Tab</div>
      </KubeTabWrapper>
    );
    expect(screen.getByRole('status')).toBeDefined();
    expect(screen.getByTestId('overview-content')).toBeDefined();
    unmountOverview();
  });

  it('is NOT shown for another cluster that is healthy', () => {
    // c1 is down, c2 is healthy
    useKubeStore.getState().setReachability({
      id: 'c1',
      ok: false,
      since: Date.now(),
      error: 'down'
    });

    render(
      <KubeTabWrapper tab={otherClusterTab}>
        <div data-testid="other-content">Other Cluster Content</div>
      </KubeTabWrapper>
    );

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByTestId('other-content')).toBeDefined();
  });
});
