// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeTab } from '../kubeTabs';
import { useKubeStore } from '../kube.store';
import type { UseKubeListOptions, UseKubeListResult } from '../useKubeList';
import { KubeApplicationTab } from './KubeApplicationTab';

vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {},
    session: { loadTabs: vi.fn(), saveTabs: vi.fn() }
  },
  invoke: vi.fn()
}));

const capturedOptions: UseKubeListOptions[] = [];
type HookMock = (opts: UseKubeListOptions) => UseKubeListResult;
let hookImpl: HookMock | null = null;

vi.mock('../useKubeList', () => ({
  useKubeList: (opts: UseKubeListOptions) => {
    capturedOptions.push(opts);
    if (hookImpl) return hookImpl(opts);
    return {
      list: null,
      loading: false,
      loadingMore: false,
      error: '',
      live: true,
      retrying: false,
      loadMore: vi.fn(() => Promise.resolve()),
      refresh: vi.fn()
    };
  }
}));

vi.mock('./metrics/KubeMetricsPanel', () => ({
  KubeMetricsPanel: (props: { target?: { namespace: string; pods: string[] } }) => (
    <div
      data-testid="kube-metrics-panel"
      data-namespace={props.target?.namespace}
      data-pods={props.target?.pods.join(',')}
    />
  )
}));

describe('KubeApplicationTab', () => {
  const dummyTab: KubeTab = {
    id: 'tab-app-detail-1',
    title: 'frontend-app',
    kubeTool: 'application',
    kubeClusterId: 'cluster-1',
    kubeToolArgs: {
      application: {
        namespace: 'prod',
        instance: 'frontend-app',
        labelSelector: 'app.kubernetes.io/instance=frontend-app'
      }
    }
  };

  beforeEach(() => {
    capturedOptions.length = 0;
    useKubeStore.setState({
      clusters: [
        {
          id: 'cluster-1',
          name: 'prod-cluster',
          kind: 'kubernetes',
          contextName: 'ctx',
          serverUrl: 'https://x',
          authKind: 'token',
          insecureSkipTlsVerify: false,
          credentialSource: 'sealed',
          readOnly: false
        }
      ],
      scope: { 'cluster-1': null }
    });
  });

  afterEach(() => {
    cleanup();
    hookImpl = null;
    vi.clearAllMocks();
  });

  it('renders properties, Workloads table and related resources, omitting empty sections', async () => {
    const deploymentObj = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'frontend-web',
        namespace: 'prod',
        creationTimestamp: '2026-10-01T12:00:00Z',
        labels: {
          'app.kubernetes.io/name': 'frontend',
          'app.kubernetes.io/instance': 'frontend-app',
          'app.kubernetes.io/managed-by': 'Helm',
          'app.kubernetes.io/version': '2.1.0'
        }
      },
      spec: { replicas: 3 },
      status: { readyReplicas: 3 }
    };

    const podObj = {
      kind: 'Pod',
      metadata: {
        name: 'frontend-web-1234-abc',
        namespace: 'prod',
        creationTimestamp: '2026-10-01T12:05:00Z'
      },
      spec: {
        nodeName: 'worker-node-1',
        containers: [{ name: 'web' }]
      },
      status: {
        phase: 'Running',
        containerStatuses: [{ name: 'web', ready: true, restartCount: 0 }]
      }
    };

    const serviceObj = {
      kind: 'Service',
      metadata: {
        name: 'frontend-svc',
        namespace: 'prod',
        creationTimestamp: '2026-10-01T12:00:00Z'
      },
      spec: {
        type: 'ClusterIP',
        clusterIP: '10.96.0.10',
        ports: [{ port: 80, protocol: 'TCP' }]
      }
    };

    const secretObj = {
      kind: 'Secret',
      metadata: {
        name: 'frontend-secret',
        namespace: 'prod',
        creationTimestamp: '2026-10-01T12:00:00Z'
      },
      type: 'Opaque',
      data: {
        password: 'SUPER_SECRET_VALUE_DO_NOT_REVEAL'
      }
    };

    hookImpl = (opts: UseKubeListOptions) => {
      const res = opts.key?.resource;
      let objects: Array<Record<string, unknown>> = [];
      if (res === 'deployments') objects = [deploymentObj];
      else if (res === 'pods') objects = [podObj];
      else if (res === 'services') objects = [serviceObj];
      else if (res === 'secrets') objects = [secretObj];
      // Ingresses, ConfigMaps, ServiceAccounts return empty -> should be omitted

      return {
        list: { columns: [], rows: [], refs: [], objects },
        loading: false,
        loadingMore: false,
        error: '',
        live: true,
        retrying: false,
        loadMore: vi.fn(() => Promise.resolve()),
        refresh: vi.fn()
      };
    };

    render(<KubeApplicationTab tab={dummyTab} />);

    // Properties block
    expect(screen.getAllByText('frontend-app').length).toBeGreaterThan(0);
    expect(screen.getAllByText('frontend').length).toBeGreaterThan(0);
    expect(screen.getByText('prod')).toBeDefined();
    expect(screen.getAllByText('Helm').length).toBeGreaterThan(0);
    expect(screen.getAllByText('2.1.0').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Running').length).toBeGreaterThan(0);

    // Labels chip
    expect(screen.getByText('app.kubernetes.io/instance=')).toBeDefined();

    // Workloads table
    expect(screen.getByText('frontend-web')).toBeDefined();
    expect(screen.getByText('Workloads (1)')).toBeDefined();

    // The metrics panel is drawn for the application's pods
    const panel = screen.getByTestId('kube-metrics-panel');
    expect(panel.getAttribute('data-namespace')).toBe('prod');
    expect(panel.getAttribute('data-pods')).toBe('frontend-web-1234-abc');

    // Pods table
    expect(screen.getByText('Pods (1)')).toBeDefined();
    expect(screen.getByText('frontend-web-1234-abc')).toBeDefined();
    expect(screen.getByText('worker-node-1')).toBeDefined();

    // Services table
    expect(screen.getByText('Services (1)')).toBeDefined();
    expect(screen.getByText('frontend-svc')).toBeDefined();
    expect(screen.getByText('10.96.0.10')).toBeDefined();

    // Secrets table
    expect(screen.getByText('Secrets (1)')).toBeDefined();
    expect(screen.getByText('frontend-secret')).toBeDefined();

    // Empty sections omitted
    expect(screen.queryByText(/Ingresses/)).toBeNull();
    expect(screen.queryByText(/ConfigMaps/)).toBeNull();
    expect(screen.queryByText(/ServiceAccounts/)).toBeNull();

    // Unified tab header
    const header = screen.getByTestId('kube-tab-header');
    expect(header).toBeDefined();
    expect(within(header).getByText('frontend-app')).toBeDefined();
    expect(within(header).getByText('Application')).toBeDefined();
    expect(within(header).getByText('prod · prod-cluster')).toBeDefined();
    expect(within(header).getByRole('button', { name: 'Refresh' })).toBeDefined();
  });

  it('passes the selector to related resource lists', () => {
    hookImpl = () => ({
      list: { columns: [], rows: [], refs: [], objects: [] },
      loading: false,
      loadingMore: false,
      error: '',
      live: true,
      retrying: false,
      loadMore: vi.fn(() => Promise.resolve()),
      refresh: vi.fn()
    });

    render(<KubeApplicationTab tab={dummyTab} />);

    const relatedResources = [
      'pods',
      'services',
      'ingresses',
      'configmaps',
      'secrets',
      'serviceaccounts'
    ];
    for (const res of relatedResources) {
      const opt = capturedOptions.find(o => o.key?.resource === res);
      expect(opt).toBeDefined();
      expect(opt?.namespace).toBe('prod');
      expect(opt?.labelSelector).toBe('app.kubernetes.io/instance=frontend-app');
    }
  });

  it('renders Secrets with names and types only, never secret values', () => {
    const secretObj = {
      kind: 'Secret',
      metadata: {
        name: 'api-token',
        namespace: 'prod',
        creationTimestamp: '2026-10-01T12:00:00Z'
      },
      type: 'kubernetes.io/service-account-token',
      data: {
        token: 'eyJhGciOiJSUzI1NiIsImtpZCI6InRlc3QifQ.SECRET_TOKEN_VALUE'
      }
    };

    hookImpl = (opts: UseKubeListOptions) => {
      const res = opts.key?.resource;
      const objects = res === 'secrets' ? [secretObj] : [];
      return {
        list: { columns: [], rows: [], refs: [], objects },
        loading: false,
        loadingMore: false,
        error: '',
        live: true,
        retrying: false,
        loadMore: vi.fn(() => Promise.resolve()),
        refresh: vi.fn()
      };
    };

    render(<KubeApplicationTab tab={dummyTab} />);

    expect(screen.getByText('api-token')).toBeDefined();
    expect(screen.getByText('kubernetes.io/service-account-token')).toBeDefined();
    // Verify secret value is NEVER in DOM
    expect(screen.queryByText(/SECRET_TOKEN_VALUE/)).toBeNull();
  });

  it('restores from session args and degrades missing labelSelector to instance label', () => {
    const restoredTab: KubeTab = {
      id: 'tab-restored',
      title: 'backend-worker',
      kubeTool: 'application',
      kubeClusterId: 'cluster-1',
      kubeToolArgs: {
        application: {
          namespace: 'staging',
          instance: 'backend-worker'
          // labelSelector is omitted (old session)
        }
      }
    };

    hookImpl = () => ({
      list: { columns: [], rows: [], refs: [], objects: [] },
      loading: false,
      loadingMore: false,
      error: '',
      live: true,
      retrying: false,
      loadMore: vi.fn(() => Promise.resolve()),
      refresh: vi.fn()
    });

    render(<KubeApplicationTab tab={restoredTab} />);

    // Check that related lists received the fallback labelSelector
    const podOpt = capturedOptions.find(o => o.key?.resource === 'pods');
    expect(podOpt?.labelSelector).toBe('app.kubernetes.io/instance=backend-worker');
    expect(podOpt?.namespace).toBe('staging');
  });
});
