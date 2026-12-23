// @vitest-environment happy-dom
import { forgetViewState } from '../objectViewCache';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeObjectRef, KubeTableResult } from '@ext/kubernetes/shared/types';
import type { ObjectSummary } from '../objectSummary';
import { NETWORK_CONFIG_OVERVIEWS } from '../overview/networkConfig';
import type { KubeObject } from '../columns/types';
import type { OverviewContext } from '../overview/types';
import { OverviewEditContext } from './edit/editContext';
import { makeController } from './edit/testController';
import { KubeOverviewSections } from './KubeOverviewSections';

vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {}
  },
  invoke: vi.fn()
}));

const overviewForMock = vi.fn();
vi.mock('../overview/index', () => ({
  overviewFor: (...args: unknown[]) => overviewForMock(...args),
  // The generic layout of a kind without a page is tested with its own module; here a kind without a spec keeps the summary rows.
  genericOverview: () => []
}));

const openKubeLinkMock = vi.fn();
vi.mock('../openKubeObject', () => ({
  openKubeLink: (...args: unknown[]) => openKubeLinkMock(...args),
  openKubeObject: vi.fn()
}));

vi.mock('./KubeRelatedLists', () => ({
  KubeRelatedLists: () => <div data-testid="kube-related-lists" />
}));

const mockRef: KubeObjectRef = {
  group: 'apps',
  version: 'v1',
  resource: 'deployments',
  kind: 'Deployment',
  name: 'my-deploy',
  namespace: 'prod'
};

const mockSummary: ObjectSummary = {
  rows: [
    { label: 'Namespace', value: 'prod' },
    { label: 'Created', value: '2026-01-01T00:00:00Z' }
  ],
  labels: [['app', 'web']],
  conditions: [{ type: 'Available', status: 'True', reason: 'MinimumReplicasAvailable' }],
  owners: [{ kind: 'ReplicaSet', name: 'my-rs' }]
};

const mockEvents: KubeTableResult = {
  resource: {
    group: '',
    version: 'v1',
    resource: 'events',
    kind: 'Event',
    singular: 'event',
    namespaced: true,
    verbs: [],
    shortNames: []
  },
  columns: [
    { name: 'Type', type: 'string', priority: 0 },
    { name: 'Reason', type: 'string', priority: 0 },
    { name: 'Message', type: 'string', priority: 0 },
    { name: 'Last Seen', type: 'string', priority: 0 }
  ],
  rows: [['Normal', 'ScalingReplicaSet', 'Scaled up replica set', '5m']],
  refs: []
};

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  overviewForMock.mockReset();
  openKubeLinkMock.mockReset();
});

describe('KubeOverviewSections', () => {
  it('renders overviewFor spec sections with title, rows, tone, and table', () => {
    const onOpenLink = vi.fn();

    overviewForMock.mockReturnValue({
      group: 'apps',
      kind: 'Deployment',
      summarize: () => [
        {
          rows: [
            { label: 'Replicas', value: '3 / 3 ready', tone: 'ok' },
            {
              label: 'Service',
              value: 'web-svc',
              link: { kind: 'Service', name: 'web-svc' }
            }
          ]
        },
        {
          title: 'Containers',
          rows: [{ label: 'App', value: 'web:v1', mono: true }],
          table: {
            headers: ['Name', 'Image', 'Port'],
            lines: [['app', 'nginx:latest', '80/TCP']]
          }
        }
      ]
    });

    render(
      <KubeOverviewSections
        clusterId="c1"
        refObj={mockRef}
        object={{
          metadata: {
            name: 'my-deploy',
            namespace: 'prod',
            labels: { app: 'web', env: 'prod' },
            annotations: { 'deployment.kubernetes.io/revision': '2' },
            ownerReferences: [{ kind: 'ClusterRole', name: 'admin-role' }]
          },
          status: {
            conditions: [{ type: 'Progressing', status: 'True', reason: 'NewReplicaSetAvailable' }]
          }
        }}
        summary={mockSummary}
        events={mockEvents}
        onOpenLink={onOpenLink}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    // Kind section rows
    expect(screen.getByText('Replicas')).toBeDefined();
    expect(screen.getByText('3 / 3 ready')).toBeDefined();
    expect(screen.getByText('Containers')).toBeDefined();
    expect(screen.getByText('nginx:latest')).toBeDefined();

    // Link in row
    const linkBtn = screen.getByText('web-svc');
    fireEvent.click(linkBtn);
    expect(onOpenLink).toHaveBeenCalledWith({ kind: 'Service', name: 'web-svc' });

    // Common blocks: Labels
    expect(screen.getByText('Labels (2)')).toBeDefined();
    expect(screen.getByText('web')).toBeDefined();
    expect(screen.getByText('prod')).toBeDefined();

    // Common blocks: Annotations
    expect(screen.getByText('Annotations (1)')).toBeDefined();
    expect(screen.getByText('deployment.kubernetes.io/revision:')).toBeDefined();

    // Common blocks: Conditions
    expect(screen.getByText('Conditions (1)')).toBeDefined();
    expect(screen.getByText('Progressing')).toBeDefined();

    // Common blocks: Controlled By
    expect(screen.getByText('Controlled By')).toBeDefined();
    const ownerBtn = screen.getByText('admin-role');
    fireEvent.click(ownerBtn);
    expect(onOpenLink).toHaveBeenCalledWith({
      kind: 'ClusterRole',
      name: 'admin-role',
      namespace: 'prod'
    });

    // Events
    expect(screen.getByText('ScalingReplicaSet')).toBeDefined();
    expect(screen.getByText('Scaled up replica set')).toBeDefined();
  });

  it('falls back to summary.rows when overviewFor returns undefined', () => {
    overviewForMock.mockReturnValue(undefined);

    render(
      <KubeOverviewSections
        clusterId="c1"
        refObj={mockRef}
        object={{}}
        summary={mockSummary}
        events={null}
        onOpenLink={vi.fn()}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    expect(screen.getByText('Namespace')).toBeDefined();
    expect(screen.getByText('prod')).toBeDefined();
    expect(screen.getByText('Created')).toBeDefined();
  });

  it('renders "No events found" when events list is empty', () => {
    overviewForMock.mockReturnValue(undefined);

    render(
      <KubeOverviewSections
        clusterId="c1"
        refObj={mockRef}
        object={{}}
        summary={mockSummary}
        events={{
          resource: mockEvents.resource,
          columns: mockEvents.columns,
          rows: [],
          refs: []
        }}
        onOpenLink={vi.fn()}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    expect(screen.getByText('No events found')).toBeDefined();
  });

  it('renders Secret keys and buttons for Secret objects', () => {
    overviewForMock.mockReturnValue(undefined);
    const secretSummary: ObjectSummary = {
      rows: [{ label: 'Type', value: 'Opaque' }],
      labels: [],
      conditions: [],
      owners: [],
      secretKeys: ['apiKey', 'dbPassword']
    };

    const revealSecretKey = vi.fn();
    const editSecretKey = vi.fn();

    render(
      <KubeOverviewSections
        clusterId="c1"
        refObj={{ ...mockRef, kind: 'Secret', resource: 'secrets' }}
        object={{}}
        summary={secretSummary}
        events={null}
        onOpenLink={vi.fn()}
        revealed={{ apiKey: 'secret-val-123' }}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={editSecretKey}
        revealSecretKey={revealSecretKey}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    expect(screen.getByText('Keys')).toBeDefined();
    expect(screen.getByText('apiKey')).toBeDefined();
    expect(screen.getByText('secret-val-123')).toBeDefined();
    expect(screen.getByText('dbPassword')).toBeDefined();

    // Reveal button for unrevealed key
    const revealBtn = screen.getByRole('button', { name: 'Reveal' });
    fireEvent.click(revealBtn);
    expect(revealSecretKey).toHaveBeenCalledWith('dbPassword');
  });

  it('renders a section with table.kinds and table.links and routes link clicks to openKubeLink', () => {
    overviewForMock.mockReturnValue({
      group: 'apps',
      kind: 'Deployment',
      summarize: () => [
        {
          title: 'Endpoints Table',
          rows: [],
          table: {
            headers: ['Service', 'Port'],
            lines: [['auth-svc', '443/TCP']],
            kinds: ['link', 'text'],
            links: [[{ kind: 'Service', name: 'auth-svc', namespace: 'prod' }, undefined]]
          }
        }
      ]
    });

    render(
      <KubeOverviewSections
        clusterId="c1"
        refObj={mockRef}
        object={{}}
        summary={mockSummary}
        events={null}
        onOpenLink={vi.fn()}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    const link = screen.getByRole('link', { name: 'auth-svc' });
    expect(link).toBeDefined();
    fireEvent.click(link);
    expect(openKubeLinkMock).toHaveBeenCalledWith(
      'c1',
      { kind: 'Service', name: 'auth-svc', namespace: 'prod' },
      'prod'
    );
  });

  it('renders consecutive sections with the same group as one card, respecting collapsed state', () => {
    overviewForMock.mockReturnValue({
      group: 'apps',
      kind: 'Deployment',
      summarize: () => [
        {
          group: 'Container: nginx',
          collapsed: true,
          title: 'Details',
          rows: [{ label: 'Image', value: 'nginx:1.25' }]
        },
        {
          group: 'Container: nginx',
          title: 'Ports',
          rows: [{ label: 'HTTP', value: '80' }]
        }
      ]
    });

    render(
      <KubeOverviewSections
        clusterId="c1"
        refObj={mockRef}
        object={{}}
        summary={mockSummary}
        events={null}
        onOpenLink={vi.fn()}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    // Group card title
    const groupHeader = screen.getByText('Container: nginx');
    expect(groupHeader).toBeDefined();

    // Starts collapsed: inner content should not be displayed
    expect(screen.queryByText('Image')).toBeNull();
    expect(screen.queryByText('nginx:1.25')).toBeNull();

    // Click to expand
    fireEvent.click(groupHeader);
    expect(screen.getByText('Image')).toBeDefined();
    expect(screen.getByText('nginx:1.25')).toBeDefined();
    expect(screen.getByText('Ports')).toBeDefined();
    expect(screen.getByText('HTTP')).toBeDefined();

    // Click again to collapse
    fireEvent.click(groupHeader);
    expect(screen.queryByText('Image')).toBeNull();
  });

  it('a page built again keeps the groups the person opened', () => {
    overviewForMock.mockReturnValue({
      group: 'apps',
      kind: 'Deployment',
      summarize: () => [
        {
          group: 'Container: nginx',
          collapsed: true,
          title: 'Details',
          rows: [{ label: 'Image', value: 'nginx:1.25' }]
        }
      ]
    });
    const page = () => (
      <KubeOverviewSections
        clusterId="c1"
        tabId="tab-keep"
        refObj={mockRef}
        object={{}}
        summary={mockSummary}
        events={null}
        onOpenLink={vi.fn()}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );
    const first = render(page());
    fireEvent.click(screen.getByText('Container: nginx'));
    expect(screen.getByText('Image')).toBeDefined();
    first.unmount();
    render(page());
    // Opened before, so it is open again; it started closed.
    expect(screen.getByText('Image')).toBeDefined();
    forgetViewState('tab-keep');
  });

  it('renders Conditions and Events in KubeGrid', () => {
    overviewForMock.mockReturnValue(undefined);

    const fullEvents: KubeTableResult = {
      resource: {
        group: '',
        version: 'v1',
        resource: 'events',
        kind: 'Event',
        singular: 'event',
        namespaced: true,
        verbs: [],
        shortNames: []
      },
      columns: [
        { name: 'Type', type: 'string', priority: 0 },
        { name: 'Reason', type: 'string', priority: 0 },
        { name: 'Object', type: 'string', priority: 0 },
        { name: 'Message', type: 'string', priority: 0 },
        { name: 'Count', type: 'integer', priority: 0 },
        { name: 'Age', type: 'string', priority: 0 }
      ],
      rows: [['Warning', 'BackOff', 'pod/web-1', 'CrashLoopBackOff', 5, '2026-11-01T12:00:00Z']],
      refs: []
    };

    render(
      <KubeOverviewSections
        clusterId="c1"
        refObj={mockRef}
        object={{
          status: {
            conditions: [
              { type: 'Ready', status: 'True', reason: 'PodReady', message: 'All containers ready' }
            ]
          }
        }}
        summary={mockSummary}
        events={fullEvents}
        onOpenLink={vi.fn()}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    // Conditions grid
    expect(screen.getByText('Conditions (1)')).toBeDefined();
    expect(screen.getByText('Ready')).toBeDefined();
    expect(screen.getByText('PodReady')).toBeDefined();

    // Events grid
    expect(screen.getByText('Events')).toBeDefined();
    expect(screen.getByText('BackOff')).toBeDefined();
    expect(screen.getByText('pod/web-1')).toBeDefined();
    expect(screen.getByText('CrashLoopBackOff')).toBeDefined();
  });

  it('mounts KubeMetricsPanel with clusterId and object', () => {
    overviewForMock.mockReturnValue(undefined);

    render(
      <KubeOverviewSections
        clusterId="cluster-abc"
        refObj={mockRef}
        object={{ kind: 'Pod', metadata: { name: 'my-pod', namespace: 'prod' } }}
        summary={mockSummary}
        events={null}
        onOpenLink={vi.fn()}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    expect(screen.getByTestId('kube-metrics-panel')).toBeDefined();
  });

  it('with editing enabled, a Service spec renders its property labels and one Selector heading', () => {
    const serviceRef: KubeObjectRef = {
      group: '',
      version: 'v1',
      resource: 'services',
      kind: 'Service',
      name: 'web-svc',
      namespace: 'prod'
    };
    const serviceObj = {
      kind: 'Service',
      metadata: { name: 'web-svc', namespace: 'prod' },
      spec: {
        type: 'ClusterIP',
        clusterIP: '10.96.0.1',
        selector: { app: 'web' }
      }
    };
    const serviceOverview = NETWORK_CONFIG_OVERVIEWS.find(o => o.kind === 'Service')!;
    overviewForMock.mockReturnValue({
      group: '',
      kind: 'Service',
      summarize: (obj: KubeObject, ctx: OverviewContext) => serviceOverview.summarize(obj, ctx)
    });

    const kit = makeController(serviceObj, { enabled: true });
    render(
      <OverviewEditContext.Provider value={kit.controller}>
        <KubeOverviewSections
          clusterId="c1"
          refObj={serviceRef}
          object={serviceObj}
          summary={mockSummary}
          events={null}
          onOpenLink={vi.fn()}
          revealed={{}}
          setRevealed={vi.fn()}
          secretEdit={null}
          setSecretEdit={vi.fn()}
          editSecretKey={vi.fn()}
          revealSecretKey={vi.fn()}
          saveSecretKey={vi.fn()}
          deleteSecretKeyAction={vi.fn()}
          busy={null}
          locked={false}
        />
      </OverviewEditContext.Provider>
    );

    expect(screen.getAllByText('Type').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Cluster IP')).toBeDefined();
    expect(screen.getByText('Selector')).toBeDefined();
  });

  it('a ResourceQuota lets only the Hard column be edited, and an edit goes to spec.hard (UAT: quota editing)', () => {
    const quotaRef: KubeObjectRef = {
      group: '',
      version: 'v1',
      resource: 'resourcequotas',
      kind: 'ResourceQuota',
      name: 'compute',
      namespace: 'prod'
    };
    const quotaObj = {
      kind: 'ResourceQuota',
      metadata: { name: 'compute', namespace: 'prod' },
      spec: { hard: { cpu: '4', memory: '8Gi' } },
      status: { hard: { cpu: '4', memory: '8Gi' }, used: { cpu: '2', memory: '4Gi' } }
    };
    const quotaOverview = NETWORK_CONFIG_OVERVIEWS.find(o => o.kind === 'ResourceQuota')!;
    overviewForMock.mockReturnValue({
      group: '',
      kind: 'ResourceQuota',
      summarize: (obj: KubeObject, ctx: OverviewContext) => quotaOverview.summarize(obj, ctx)
    });

    const kit = makeController(quotaObj, { enabled: true });
    render(
      <OverviewEditContext.Provider value={kit.controller}>
        <KubeOverviewSections
          clusterId="c1"
          refObj={quotaRef}
          object={quotaObj}
          summary={mockSummary}
          events={null}
          onOpenLink={vi.fn()}
          revealed={{}}
          setRevealed={vi.fn()}
          secretEdit={null}
          setSecretEdit={vi.fn()}
          editSecretKey={vi.fn()}
          revealSecretKey={vi.fn()}
          saveSecretKey={vi.fn()}
          deleteSecretKeyAction={vi.fn()}
          busy={null}
          locked={false}
        />
      </OverviewEditContext.Provider>
    );

    // All four columns are there; only Hard has controls, one per resource.
    for (const header of ['Resource', 'Used', 'Hard', '%']) {
      expect(screen.getAllByRole('columnheader', { name: header }).length).toBe(1);
    }
    const cpu = screen.getByRole('button', { name: 'Edit cpu Hard' });
    expect(screen.getByRole('button', { name: 'Edit memory Hard' })).toBeDefined();
    expect(screen.queryByRole('button', { name: /Edit cpu Used/ })).toBeNull();

    fireEvent.doubleClick(cpu);
    const input = screen.getByRole('textbox', { name: /cpu Hard/ });
    fireEvent.change(input, { target: { value: '6' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(kit.controller.set).toHaveBeenCalledWith(
      expect.objectContaining({ path: ['spec', 'hard', 'cpu'] }),
      '6'
    );
  });

  it('a ConfigMap renders each key once with editing on, and with editing off the table renders once', () => {
    const cmRef: KubeObjectRef = {
      group: '',
      version: 'v1',
      resource: 'configmaps',
      kind: 'ConfigMap',
      name: 'app-cm',
      namespace: 'prod'
    };
    const cmObj = {
      kind: 'ConfigMap',
      metadata: { name: 'app-cm', namespace: 'prod' },
      data: { 'app.conf': 'port=8080' }
    };
    const cmOverview = NETWORK_CONFIG_OVERVIEWS.find(o => o.kind === 'ConfigMap')!;
    overviewForMock.mockReturnValue({
      group: '',
      kind: 'ConfigMap',
      summarize: (obj: KubeObject, ctx: OverviewContext) => cmOverview.summarize(obj, ctx)
    });

    // 1. With editing ON: editable map renders the key once
    const kit = makeController(cmObj, { enabled: true });
    const { unmount } = render(
      <OverviewEditContext.Provider value={kit.controller}>
        <KubeOverviewSections
          clusterId="c1"
          refObj={cmRef}
          object={cmObj}
          summary={mockSummary}
          events={null}
          onOpenLink={vi.fn()}
          revealed={{}}
          setRevealed={vi.fn()}
          secretEdit={null}
          setSecretEdit={vi.fn()}
          editSecretKey={vi.fn()}
          revealSecretKey={vi.fn()}
          saveSecretKey={vi.fn()}
          deleteSecretKeyAction={vi.fn()}
          busy={null}
          locked={false}
        />
      </OverviewEditContext.Provider>
    );

    expect(screen.getAllByText('app.conf')).toHaveLength(1);
    unmount();

    // 2. With editing OFF: data rows render the key once
    const { unmount: unmount2 } = render(
      <KubeOverviewSections
        clusterId="c1"
        refObj={cmRef}
        object={cmObj}
        summary={mockSummary}
        events={null}
        onOpenLink={vi.fn()}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    expect(screen.getAllByText('app.conf')).toHaveLength(1);
    unmount2();

    // 3. Immutable ConfigMap with editing OFF: table renders the key once
    const immObj = {
      kind: 'ConfigMap',
      metadata: { name: 'app-cm', namespace: 'prod' },
      immutable: true,
      data: { 'app.conf': 'port=8080' }
    };
    render(
      <KubeOverviewSections
        clusterId="c1"
        refObj={cmRef}
        object={immObj}
        summary={mockSummary}
        events={null}
        onOpenLink={vi.fn()}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    expect(screen.getAllByText('app.conf')).toHaveLength(1);
  });

  it('a mapEdit section with nothing to list says what that means while editing is off', () => {
    const npRef: KubeObjectRef = {
      group: 'networking.k8s.io',
      version: 'v1',
      resource: 'networkpolicies',
      kind: 'NetworkPolicy',
      name: 'allow-all',
      namespace: 'prod'
    };
    const npObj = {
      kind: 'NetworkPolicy',
      metadata: { name: 'allow-all', namespace: 'prod' },
      spec: { podSelector: {} }
    };
    overviewForMock.mockReturnValue({
      group: 'networking.k8s.io',
      kind: 'NetworkPolicy',
      summarize: () => [
        { rows: [{ label: 'Name', value: 'allow-all' }] },
        {
          title: 'Pod Selector',
          rows: [],
          emptyText: 'Selects all pods ({})',
          mapEdit: { path: ['spec', 'podSelector', 'matchLabels'], label: 'Pod Selector' }
        }
      ]
    });

    render(
      <KubeOverviewSections
        clusterId="c1"
        refObj={npRef}
        object={npObj}
        summary={mockSummary}
        events={null}
        onOpenLink={vi.fn()}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    expect(screen.getByText('Pod Selector')).toBeDefined();
    expect(screen.getByText('Selects all pods ({})')).toBeDefined();
  });

  it('a section with table and mapEdit suppresses table while mapEditing', () => {
    const cmRef: KubeObjectRef = {
      group: '',
      version: 'v1',
      resource: 'configmaps',
      kind: 'ConfigMap',
      name: 'app-cm',
      namespace: 'prod'
    };
    const cmObj = {
      kind: 'ConfigMap',
      metadata: { name: 'app-cm', namespace: 'prod' },
      data: { 'app.conf': 'port=8080' }
    };
    overviewForMock.mockReturnValue({
      group: '',
      kind: 'ConfigMap',
      summarize: () => [
        { rows: [{ label: 'Name', value: 'app-cm' }] },
        {
          title: 'Data',
          rows: [],
          table: {
            headers: ['Key', 'Value'],
            kinds: ['text', 'text'],
            lines: [['app.conf', 'port=8080']]
          },
          mapEdit: { path: ['data'], label: 'Data' }
        }
      ]
    });

    const kit = makeController(cmObj, { enabled: true });
    render(
      <OverviewEditContext.Provider value={kit.controller}>
        <KubeOverviewSections
          clusterId="c1"
          refObj={cmRef}
          object={cmObj}
          summary={mockSummary}
          events={null}
          onOpenLink={vi.fn()}
          revealed={{}}
          setRevealed={vi.fn()}
          secretEdit={null}
          setSecretEdit={vi.fn()}
          editSecretKey={vi.fn()}
          revealSecretKey={vi.fn()}
          saveSecretKey={vi.fn()}
          deleteSecretKeyAction={vi.fn()}
          busy={null}
          locked={false}
        />
      </OverviewEditContext.Provider>
    );

    expect(screen.getAllByText('app.conf')).toHaveLength(1);
  });

  it('mutable ConfigMap, editing disabled: Data grid renders (not a dl) and 5,000-character value is truncated by grid; editing enabled: one grid', () => {
    const cmRef: KubeObjectRef = {
      group: '',
      version: 'v1',
      resource: 'configmaps',
      kind: 'ConfigMap',
      name: 'big-cm',
      namespace: 'prod'
    };
    const longValue = 'X'.repeat(5000);
    const cmObj = {
      kind: 'ConfigMap',
      metadata: { name: 'big-cm', namespace: 'prod' },
      data: { 'payload.txt': longValue }
    };
    const cmOverview = NETWORK_CONFIG_OVERVIEWS.find(o => o.kind === 'ConfigMap')!;
    overviewForMock.mockReturnValue({
      group: '',
      kind: 'ConfigMap',
      summarize: (obj: KubeObject, ctx: OverviewContext) => cmOverview.summarize(obj, ctx)
    });

    // 1. Editing disabled (editing OFF): Data grid renders, value is truncated (not a dl)
    const { container, unmount } = render(
      <KubeOverviewSections
        clusterId="c1"
        refObj={cmRef}
        object={cmObj}
        summary={mockSummary}
        events={null}
        onOpenLink={vi.fn()}
        revealed={{}}
        setRevealed={vi.fn()}
        secretEdit={null}
        setSecretEdit={vi.fn()}
        editSecretKey={vi.fn()}
        revealSecretKey={vi.fn()}
        saveSecretKey={vi.fn()}
        deleteSecretKeyAction={vi.fn()}
        busy={null}
        locked={false}
      />
    );

    // Grid container is present for Data table
    expect(container.querySelector('.abc-grid-container')).not.toBeNull();
    // The full 5,000-character string must NOT be printed in full in the DOM
    expect(screen.queryByText(longValue)).toBeNull();
    // The truncated value (150 chars + '...') is displayed
    expect(screen.getByText('X'.repeat(150) + '...')).toBeDefined();
    unmount();

    // 2. Editing enabled: exactly one grid renders
    const kit = makeController(cmObj, { enabled: true });
    render(
      <OverviewEditContext.Provider value={kit.controller}>
        <KubeOverviewSections
          clusterId="c1"
          refObj={cmRef}
          object={cmObj}
          summary={mockSummary}
          events={null}
          onOpenLink={vi.fn()}
          revealed={{}}
          setRevealed={vi.fn()}
          secretEdit={null}
          setSecretEdit={vi.fn()}
          editSecretKey={vi.fn()}
          revealSecretKey={vi.fn()}
          saveSecretKey={vi.fn()}
          deleteSecretKeyAction={vi.fn()}
          busy={null}
          locked={false}
        />
      </OverviewEditContext.Provider>
    );

    expect(screen.getAllByText('payload.txt')).toHaveLength(1);
  });

  it('an empty editable table shows muted text and Add button, clicking Add creates a draft row', () => {
    const deployRef: KubeObjectRef = {
      group: 'apps',
      version: 'v1',
      resource: 'deployments',
      kind: 'Deployment',
      name: 'web-deploy',
      namespace: 'prod'
    };
    const deployObj = {
      kind: 'Deployment',
      metadata: { name: 'web-deploy', namespace: 'prod' },
      spec: {
        template: {
          spec: {
            containers: [{ name: 'web', image: 'nginx:alpine' }]
          }
        }
      }
    };
    overviewForMock.mockReturnValue({
      group: 'apps',
      kind: 'Deployment',
      summarize: () => [
        {
          title: 'Tolerations',
          rows: [],
          table: {
            headers: ['Key', 'Operator', 'Value', 'Effect', 'Seconds'],
            kinds: ['text', 'text', 'text', 'text', 'number'],
            lines: [],
            edit: {
              path: ['spec', 'template', 'spec', 'tolerations'],
              columns: [
                { field: ['key'], control: { type: 'string' } },
                { field: ['operator'], control: { type: 'enum', options: ['Equal', 'Exists'] } },
                { field: ['value'], control: { type: 'string' } },
                {
                  field: ['effect'],
                  control: {
                    type: 'enum',
                    options: ['NoSchedule', 'PreferNoSchedule', 'NoExecute']
                  }
                },
                { field: ['tolerationSeconds'], control: { type: 'int', min: 0 } }
              ],
              addable: true,
              removable: true,
              newItem: { operator: 'Exists' }
            }
          }
        }
      ]
    });

    const kit = makeController(deployObj, { enabled: true });
    render(
      <OverviewEditContext.Provider value={kit.controller}>
        <KubeOverviewSections
          clusterId="c1"
          refObj={deployRef}
          object={deployObj}
          summary={mockSummary}
          events={null}
          onOpenLink={vi.fn()}
          revealed={{}}
          setRevealed={vi.fn()}
          secretEdit={null}
          setSecretEdit={vi.fn()}
          editSecretKey={vi.fn()}
          revealSecretKey={vi.fn()}
          saveSecretKey={vi.fn()}
          deleteSecretKeyAction={vi.fn()}
          busy={null}
          locked={false}
        />
      </OverviewEditContext.Provider>
    );

    // Shows muted text
    expect(screen.getByText('No tolerations')).toBeDefined();
    // Add button is present
    const addBtn = screen.getByRole('button', { name: 'Add Tolerations' });
    expect(addBtn).toBeDefined();

    // Clicking Add creates a draft row with newItem template
    fireEvent.click(addBtn);
    expect(kit.controller.set).toHaveBeenCalledWith(
      { path: ['spec', 'template', 'spec', 'tolerations'], control: { type: 'list' } },
      [{ operator: 'Exists' }]
    );
  });
});
