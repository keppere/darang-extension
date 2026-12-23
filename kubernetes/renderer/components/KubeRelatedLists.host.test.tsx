// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeTableResult, KubeWatchBatch } from '@ext/kubernetes/shared/types';
import { KubeRelatedLists } from './KubeRelatedLists';

const openKubeLinkMock = vi.fn();
vi.mock('../openKubeObject', () => ({
  openKubeLink: (...args: unknown[]) => openKubeLinkMock(...args),
  openKubeObject: vi.fn()
}));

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

const listResourcesMock = vi.fn();
const watchStartMock = vi.fn();
const watchStopMock = vi.fn();
let batchCb: ((b: KubeWatchBatch) => void) | null = null;

vi.mock('../kube.api', () => ({
  kubeApi: {
    listResources: (...args: unknown[]) => listResourcesMock(...args),
    watchStart: (...args: unknown[]) => watchStartMock(...args),
    watchStop: (...args: unknown[]) => watchStopMock(...args),
    onWatchBatch: (cb: (b: KubeWatchBatch) => void) => {
      batchCb = cb;
      return () => {
        if (batchCb === cb) batchCb = null;
      };
    }
  }
}));

const mockPodTable: KubeTableResult = {
  resource: {
    group: '',
    version: 'v1',
    resource: 'pods',
    kind: 'Pod',
    singular: 'pod',
    namespaced: true,
    verbs: [],
    shortNames: []
  },
  columns: [
    { name: 'Name', type: 'string', priority: 0 },
    { name: 'Ready', type: 'string', priority: 0 },
    { name: 'Status', type: 'string', priority: 0 },
    { name: 'Restarts', type: 'string', priority: 0 },
    { name: 'Age', type: 'string', priority: 0 }
  ],
  rows: [
    ['pod-deploy-1', '1/1', 'Running', '0', '10m'],
    ['pod-other-2', '1/1', 'Running', '0', '10m']
  ],
  refs: [
    {
      group: '',
      version: 'v1',
      resource: 'pods',
      kind: 'Pod',
      name: 'pod-deploy-1',
      namespace: 'default'
    },
    {
      group: '',
      version: 'v1',
      resource: 'pods',
      kind: 'Pod',
      name: 'pod-other-2',
      namespace: 'default'
    }
  ],
  objects: [
    {
      metadata: {
        name: 'pod-deploy-1',
        namespace: 'default',
        ownerReferences: [{ kind: 'ReplicaSet', name: 'web-deploy-6bc7d9' }],
        labels: { app: 'web' }
      },
      spec: { nodeName: 'node-1' },
      status: { phase: 'Running', containerStatuses: [{ ready: true, restartCount: 1 }] }
    },
    {
      metadata: {
        name: 'pod-other-2',
        namespace: 'default',
        ownerReferences: [{ kind: 'ReplicaSet', name: 'other-rs' }],
        labels: { app: 'other' }
      },
      spec: { nodeName: 'node-2' },
      status: { phase: 'Running', containerStatuses: [{ ready: true, restartCount: 0 }] }
    }
  ],
  resourceVersion: '500'
};

const mockRsTable: KubeTableResult = {
  resource: {
    group: 'apps',
    version: 'v1',
    resource: 'replicasets',
    kind: 'ReplicaSet',
    singular: 'replicaset',
    namespaced: true,
    verbs: [],
    shortNames: []
  },
  columns: [
    { name: 'Name', type: 'string', priority: 0 },
    { name: 'Desired', type: 'integer', priority: 0 },
    { name: 'Current', type: 'integer', priority: 0 },
    { name: 'Ready', type: 'integer', priority: 0 },
    { name: 'Age', type: 'string', priority: 0 }
  ],
  rows: [['web-deploy-6bc7d9', '1', '1', '1', '10m']],
  refs: [
    {
      group: 'apps',
      version: 'v1',
      resource: 'replicasets',
      kind: 'ReplicaSet',
      name: 'web-deploy-6bc7d9',
      namespace: 'default'
    }
  ],
  objects: [
    {
      metadata: {
        name: 'web-deploy-6bc7d9',
        namespace: 'default',
        annotations: { 'deployment.kubernetes.io/revision': '1' },
        ownerReferences: [{ kind: 'Deployment', name: 'web-deploy', uid: 'dep-uid-1' }]
      },
      spec: {
        replicas: 1,
        template: { spec: { containers: [{ image: 'nginx:1.20' }] } }
      },
      status: { readyReplicas: 1 }
    }
  ],
  resourceVersion: '501'
};

const mockEndpointTable: KubeTableResult = {
  resource: {
    group: '',
    version: 'v1',
    resource: 'endpoints',
    kind: 'Endpoints',
    singular: 'endpoint',
    namespaced: true,
    verbs: [],
    shortNames: []
  },
  columns: [],
  rows: [],
  refs: [
    {
      group: '',
      version: 'v1',
      resource: 'endpoints',
      kind: 'Endpoints',
      name: 'web-svc',
      namespace: 'default'
    }
  ],
  objects: [
    {
      metadata: { name: 'web-svc', namespace: 'default' },
      subsets: [
        {
          addresses: [{ ip: '10.244.0.5' }],
          ports: [{ port: 8080, protocol: 'TCP' }]
        }
      ]
    }
  ],
  resourceVersion: '502'
};

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  listResourcesMock.mockReset();
  watchStartMock.mockReset();
  watchStopMock.mockReset();
  openKubeLinkMock.mockReset();
  batchCb = null;

  listResourcesMock.mockImplementation(({ key }: { key: { resource: string } }) => {
    if (key.resource === 'replicasets') return Promise.resolve(mockRsTable);
    if (key.resource === 'endpoints') return Promise.resolve(mockEndpointTable);
    return Promise.resolve(mockPodTable);
  });
  watchStartMock.mockResolvedValue({ watchId: 'w-test' });
  watchStopMock.mockResolvedValue(undefined);
});

describe('KubeRelatedLists', () => {
  it('lists related Revisions and Pods for a Deployment and filters matching pods', async () => {
    render(
      <KubeRelatedLists
        clusterId="c1"
        refObj={{
          group: 'apps',
          version: 'v1',
          resource: 'deployments',
          kind: 'Deployment',
          name: 'web-deploy',
          namespace: 'default'
        }}
        object={{
          metadata: { name: 'web-deploy', uid: 'dep-uid-1' },
          spec: {
            selector: {
              matchLabels: { app: 'web' }
            }
          }
        }}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 30));
    });

    // Revisions
    expect(screen.getByText('Revisions (1)')).toBeDefined();
    expect(screen.getByText('web-deploy-6bc7d9')).toBeDefined();
    expect(screen.getByText('nginx:1.20')).toBeDefined();

    // Pods
    expect(screen.getByText('Pods (1)')).toBeDefined();
    expect(screen.getByText('pod-deploy-1')).toBeDefined();
    expect(screen.queryByText('pod-other-2')).toBeNull();

    // Link click routes to openKubeLink
    const link = screen.getByRole('link', { name: 'pod-deploy-1' });
    fireEvent.click(link);
    expect(openKubeLinkMock).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({
        kind: 'Pod',
        name: 'pod-deploy-1',
        namespace: 'default'
      }),
      'default'
    );

    // Status tone class
    const statusCell = screen.getByText('Running');
    expect(statusCell.className).toContain('abc-grid-status-success');
  });

  it('filters pods for a Node based on spec.nodeName', async () => {
    render(
      <KubeRelatedLists
        clusterId="c1"
        refObj={{
          group: '',
          version: 'v1',
          resource: 'nodes',
          kind: 'Node',
          name: 'node-2'
        }}
        object={{}}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 30));
    });

    expect(screen.getByText('Pods (1)')).toBeDefined();
    expect(screen.getByText('pod-other-2')).toBeDefined();
    expect(screen.queryByText('pod-deploy-1')).toBeNull();
  });

  it('reads a long related list to the end, so a filter does not miss what the next page holds', async () => {
    const firstPage = {
      ...mockPodTable,
      rows: [mockPodTable.rows[0]],
      refs: [mockPodTable.refs[0]],
      objects: [mockPodTable.objects![0]],
      continue: 'page-2'
    } as KubeTableResult;
    const secondPage = {
      ...mockPodTable,
      rows: [mockPodTable.rows[1]],
      refs: [mockPodTable.refs[1]],
      objects: [mockPodTable.objects![1]]
    } as KubeTableResult;
    listResourcesMock.mockImplementation(({ continue: next }: { continue?: string }) =>
      Promise.resolve(next === 'page-2' ? secondPage : firstPage)
    );

    render(
      <KubeRelatedLists
        clusterId="c1"
        refObj={{
          group: '',
          version: 'v1',
          resource: 'namespaces',
          kind: 'Namespace',
          name: 'default'
        }}
        object={{}}
      />
    );
    await act(async () => {
      await new Promise(r => setTimeout(r, 60));
    });

    expect(listResourcesMock.mock.calls.some(([req]) => req.continue === 'page-2')).toBe(true);
    // Both pages are in the Namespace's Pods list (the mock answers the other two lists with the same table).
    expect(screen.getByText('Pods (2)')).toBeDefined();
  });

  it('matches pods and shows endpoints for a Service', async () => {
    render(
      <KubeRelatedLists
        clusterId="c1"
        refObj={{
          group: '',
          version: 'v1',
          resource: 'services',
          kind: 'Service',
          name: 'web-svc',
          namespace: 'default'
        }}
        object={{
          spec: {
            selector: { app: 'web' }
          }
        }}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 30));
    });

    // Matching pods
    expect(screen.getByText('Matching Pods (1)')).toBeDefined();
    expect(screen.getByText('pod-deploy-1')).toBeDefined();

    // Endpoints
    expect(screen.getByText('Endpoints (1)')).toBeDefined();
    expect(screen.getByText('10.244.0.5')).toBeDefined();
    expect(screen.getByText('8080/TCP')).toBeDefined();
  });

  it('renders nothing for kind with no related lists', async () => {
    const { container } = render(
      <KubeRelatedLists
        clusterId="c1"
        refObj={{
          group: '',
          version: 'v1',
          resource: 'configmaps',
          kind: 'ConfigMap',
          name: 'my-cm',
          namespace: 'default'
        }}
        object={{}}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 10));
    });

    expect(container.firstChild).toBeNull();
  });

  it('renders None when related list has zero items', async () => {
    listResourcesMock.mockResolvedValueOnce({
      resource: {
        group: '',
        version: 'v1',
        resource: 'pods',
        kind: 'Pod',
        singular: 'pod',
        namespaced: true,
        verbs: [],
        shortNames: []
      },
      columns: [],
      rows: [],
      refs: [],
      objects: [],
      resourceVersion: '600'
    });

    render(
      <KubeRelatedLists
        clusterId="c1"
        refObj={{
          group: 'apps',
          version: 'v1',
          resource: 'statefulsets',
          kind: 'StatefulSet',
          name: 'db',
          namespace: 'default'
        }}
        object={{
          spec: { selector: { matchLabels: { app: 'db' } } }
        }}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 30));
    });

    expect(screen.getByText('Pods (0)')).toBeDefined();
    expect(screen.getByText('None')).toBeDefined();
  });
});
