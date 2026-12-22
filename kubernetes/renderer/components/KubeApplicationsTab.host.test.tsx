// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The kinds' renderer packs load the stores, which read the bridge.
  const w = globalThis as unknown as { window: Record<string, unknown> };
  w.window.electron ??= new Proxy({}, { get: () => ({}) });
});
import type { KubeTab } from '../kubeTabs';
import { useKubeStore } from '../kube.store';
import type { UseKubeListOptions, UseKubeListResult } from '../useKubeList';
import { KubeApplicationsTab } from './KubeApplicationsTab';
import { activateForTest } from '@host/renderer/testing/activateForTest';
import { kubernetesRenderer } from '../index';
import { listKubeTabs } from '../kubeTabs';

activateForTest(kubernetesRenderer);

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

const mockNamespaces = vi.fn(() => Promise.resolve(['default', 'shop', 'db']));

vi.mock('../kube.api', () => ({
  kubeApi: {
    namespaces: () => mockNamespaces(),
    object: () => Promise.resolve('{}'),
    listResources: () =>
      Promise.resolve({
        resource: { group: '', version: 'v1', resource: 'namespaces' },
        columns: [],
        rows: [],
        refs: []
      })
  }
}));

type HookMock = (opts: UseKubeListOptions) => UseKubeListResult;
let hookImpl: HookMock | null = null;

vi.mock('../useKubeList', () => ({
  useKubeList: (opts: UseKubeListOptions) => {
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

describe('KubeApplicationsTab', () => {
  const dummyTab: KubeTab = {
    id: 'tab-apps-1',
    title: 'Applications',
    kubeTool: 'applications',
    kubeClusterId: 'cluster-1'
  };

  beforeEach(() => {
    useKubeStore.setState({
      clusters: [
        {
          id: 'cluster-1',
          name: 'dev',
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

  it('renders application rows grouped from workloads and handles link clicks', async () => {
    const deploymentObj = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'web-deploy',
        namespace: 'shop',
        creationTimestamp: '2026-10-01T10:00:00Z',
        labels: {
          'app.kubernetes.io/name': 'store',
          'app.kubernetes.io/instance': 'ecommerce',
          'app.kubernetes.io/managed-by': 'Helm',
          'app.kubernetes.io/version': '1.0.0'
        }
      },
      spec: { replicas: 2 },
      status: { readyReplicas: 2 }
    };

    const statefulSetObj = {
      apiVersion: 'apps/v1',
      kind: 'StatefulSet',
      metadata: {
        name: 'store-db',
        namespace: 'shop',
        creationTimestamp: '2026-09-01T10:00:00Z',
        labels: {
          'app.kubernetes.io/name': 'store',
          'app.kubernetes.io/instance': 'ecommerce',
          'app.kubernetes.io/managed-by': 'Helm',
          'app.kubernetes.io/version': '1.2.0'
        }
      },
      spec: { replicas: 1 },
      status: { readyReplicas: 1 }
    };

    hookImpl = (opts: UseKubeListOptions) => {
      const res = opts.key?.resource;
      if (res === 'deployments') {
        return {
          list: {
            columns: [],
            rows: [],
            refs: [],
            objects: [deploymentObj]
          },
          loading: false,
          loadingMore: false,
          error: '',
          live: true,
          retrying: false,
          loadMore: vi.fn(() => Promise.resolve()),
          refresh: vi.fn()
        };
      }
      if (res === 'statefulsets') {
        return {
          list: {
            columns: [],
            rows: [],
            refs: [],
            objects: [statefulSetObj]
          },
          loading: false,
          loadingMore: false,
          error: '',
          live: true,
          retrying: false,
          loadMore: vi.fn(() => Promise.resolve()),
          refresh: vi.fn()
        };
      }
      return {
        list: { columns: [], rows: [], refs: [], objects: [] },
        loading: false,
        loadingMore: false,
        error: '',
        live: true,
        retrying: false,
        loadMore: vi.fn(() => Promise.resolve()),
        refresh: vi.fn()
      };
    };

    render(<KubeApplicationsTab tab={dummyTab} />);

    // Application instance row should be visible
    expect(screen.getByText('ecommerce')).toBeDefined();
    expect(screen.getByText('store')).toBeDefined();
    expect(screen.getByText('1 Deployment, 1 StatefulSet')).toBeDefined();
    expect(screen.getByText('3/3')).toBeDefined();
    expect(screen.getByText('Running')).toBeDefined();

    // Clicking the instance link opens the application tab
    const instanceLink = screen.getByText('ecommerce');
    fireEvent.click(instanceLink);

    const appTab = listKubeTabs().find(t => t.kubeTool === 'application');
    expect(appTab).toBeDefined();
    expect(appTab?.title).toBe('ecommerce');
    expect(appTab?.kubeToolArgs?.application?.namespace).toBe('shop');
    expect(appTab?.kubeToolArgs?.application?.instance).toBe('ecommerce');
  });

  it('live update adds a new application row when items update', async () => {
    let deployObjects = [
      {
        kind: 'Deployment',
        metadata: {
          name: 'api-1',
          namespace: 'default',
          labels: {
            'app.kubernetes.io/name': 'service-one',
            'app.kubernetes.io/instance': 'first-app'
          }
        },
        spec: { replicas: 1 },
        status: { readyReplicas: 1 }
      }
    ];

    hookImpl = (opts: UseKubeListOptions) => ({
      list: {
        columns: [],
        rows: [],
        refs: [],
        objects: opts.key?.resource === 'deployments' ? deployObjects : []
      },
      loading: false,
      loadingMore: false,
      error: '',
      live: true,
      retrying: false,
      loadMore: vi.fn(() => Promise.resolve()),
      refresh: vi.fn()
    });

    const { rerender } = render(<KubeApplicationsTab tab={dummyTab} />);
    expect(screen.getByText('first-app')).toBeDefined();
    expect(screen.queryByText('second-app')).toBeNull();

    // Live update occurs: new deployment arrives
    deployObjects = [
      ...deployObjects,
      {
        kind: 'Deployment',
        metadata: {
          name: 'api-2',
          namespace: 'default',
          labels: {
            'app.kubernetes.io/name': 'service-two',
            'app.kubernetes.io/instance': 'second-app'
          }
        },
        spec: { replicas: 1 },
        status: { readyReplicas: 1 }
      }
    ];

    rerender(<KubeApplicationsTab tab={dummyTab} />);
    expect(screen.getByText('first-app')).toBeDefined();
    expect(screen.getByText('second-app')).toBeDefined();
  });

  it('an empty list in one namespace says so and offers all namespaces; in all namespaces it just says none', async () => {
    useKubeStore.setState({ scope: { 'cluster-1': 'shop' } });
    render(<KubeApplicationsTab tab={dummyTab} />);
    expect(await screen.findByText('No applications in shop.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Show all namespaces' }));
    expect(useKubeStore.getState().scope['cluster-1'] ?? undefined).toBeUndefined();

    cleanup();
    useKubeStore.setState({ scope: { 'cluster-1': null } });
    render(<KubeApplicationsTab tab={dummyTab} />);
    expect(await screen.findByText('No applications found')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Show all namespaces' })).toBeNull();
  });

  it('displays a note for a forbidden kind while other kinds still draw', async () => {
    hookImpl = (opts: UseKubeListOptions) => {
      const res = opts.key?.resource;
      if (res === 'statefulsets') {
        return {
          list: null,
          loading: false,
          loadingMore: false,
          error: 'Forbidden (403): User cannot list resource "statefulsets"',
          live: false,
          retrying: false,
          loadMore: vi.fn(() => Promise.resolve()),
          refresh: vi.fn()
        };
      }
      if (res === 'deployments') {
        return {
          list: {
            columns: [],
            rows: [],
            refs: [],
            objects: [
              {
                kind: 'Deployment',
                metadata: {
                  name: 'nginx',
                  namespace: 'default',
                  labels: {
                    'app.kubernetes.io/name': 'nginx-web',
                    'app.kubernetes.io/instance': 'nginx-app'
                  }
                },
                spec: { replicas: 1 },
                status: { readyReplicas: 1 }
              }
            ]
          },
          loading: false,
          loadingMore: false,
          error: '',
          live: true,
          retrying: false,
          loadMore: vi.fn(() => Promise.resolve()),
          refresh: vi.fn()
        };
      }
      return {
        list: { columns: [], rows: [], refs: [], objects: [] },
        loading: false,
        loadingMore: false,
        error: '',
        live: true,
        retrying: false,
        loadMore: vi.fn(() => Promise.resolve()),
        refresh: vi.fn()
      };
    };

    render(<KubeApplicationsTab tab={dummyTab} />);

    // Shows note for forbidden kind
    expect(screen.getByText('Not allowed to list StatefulSets')).toBeDefined();

    // Deployments still draw
    expect(screen.getByText('nginx-app')).toBeDefined();
  });
});
