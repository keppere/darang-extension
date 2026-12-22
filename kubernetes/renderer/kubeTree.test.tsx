import { describe, it, expect } from 'vitest';
import type { KubeResourceInfo, KubeTableResult } from '@ext/kubernetes/shared/types';
import { browsableResources } from '@ext/kubernetes/shared/kubeResources';
import { buildKubeRows, kindKey, kubeKindTitle, type KubeTreeState } from './kubeTree';

const info = (
  group: string,
  resource: string,
  kind: string,
  namespaced = true
): KubeResourceInfo => ({
  group,
  version: 'v1',
  resource,
  kind,
  singular: kind.toLowerCase(),
  namespaced,
  verbs: ['list'],
  shortNames: []
});

const POD = info('', 'pods', 'Pod');
const DEPLOY = info('apps', 'deployments', 'Deployment');
const NODE = info('', 'nodes', 'Node', false);
const NAMESPACE = info('', 'namespaces', 'Namespace', false);
const WIDGET = info('example.com', 'widgets', 'Widget');
// The store hands the builder what discovery found, already in tree order.
const ALL = browsableResources([POD, DEPLOY, NODE, WIDGET]);

const table = (
  resource: KubeResourceInfo,
  names: Array<[string, string, string?]>
): KubeTableResult => ({
  resource,
  columns: [
    { name: 'Name', type: 'string', priority: 0 },
    { name: 'Status', type: 'string', priority: 0 }
  ],
  rows: names.map(([name, status]) => [name, status]),
  refs: names.map(([name, , namespace]) => ({
    group: resource.group,
    version: 'v1',
    resource: resource.resource,
    kind: resource.kind,
    name,
    ...(namespace ? { namespace } : {})
  }))
});

const closed: KubeTreeState = { expanded: new Set(), contents: {} };
const titles = (rows: Array<{ title: string }>) => rows.map(r => r.title);

const SHOP = {
  key: 'shop/shop',
  instance: 'shop',
  application: 'store',
  namespace: 'payments',
  managedBy: 'Helm',
  version: '1.2.0',
  workloads: '1 Deployment',
  ready: '2/2',
  status: 'Running' as const
};

describe('buildKubeRows', () => {
  it('opens Applications onto the applications, as a kind opens onto its objects', () => {
    const closedRow = buildKubeRows(ALL, closed, '', false).rows.find(
      r => r.key === 'p:applications'
    )!;
    expect(closedRow).toMatchObject({ expandable: true, expanded: false });

    const loading = buildKubeRows(
      ALL,
      { expanded: new Set(['p:applications']), contents: {}, applications: { status: 'loading' } },
      '',
      false
    ).rows.find(r => r.key === 'p:applications')!;
    expect(loading).toMatchObject({ expanded: true, accessories: 'Loading…' });

    const { rows, nodes } = buildKubeRows(
      ALL,
      {
        expanded: new Set(['p:applications']),
        contents: {},
        applications: { status: 'ready', apps: [SHOP] }
      },
      '',
      true
    );
    const at = rows.findIndex(r => r.key === 'p:applications');
    expect(rows[at]).toMatchObject({ accessories: '1' });
    expect(rows[at + 1]).toMatchObject({
      key: 'a:payments/shop',
      title: 'shop',
      accessories: 'payments · Running',
      depth: 1
    });
    expect(nodes.get('a:payments/shop')).toEqual({ type: 'application', app: SHOP });
  });

  it('finds an application by its name once the row has been opened', () => {
    const { rows } = buildKubeRows(
      ALL,
      { expanded: new Set(), contents: {}, applications: { status: 'ready', apps: [SHOP] } },
      'shop',
      false
    );
    expect(titles(rows)).toEqual(['Applications', 'shop']);
  });

  it("lays the tree out as benPocket's sidebar does: the pages, Nodes, the folders, then Helm", () => {
    const { rows, nodes } = buildKubeRows(ALL, closed, '', false);
    expect(titles(rows)).toEqual([
      'Cluster Overview',
      'Applications',
      'Nodes',
      'Workloads',
      'Network',
      'Helm',
      'Custom Resources'
    ]);
    expect(rows[0]).toMatchObject({ title: 'Cluster Overview', depth: 0 });
    expect(rows[0].expandable).toBeFalsy();
    expect(nodes.get(rows[0].key)).toEqual({ type: 'page', page: 'overview' });
    expect(nodes.get(rows[1].key)).toEqual({ type: 'page', page: 'applications' });
    // Nodes is a kind at the top level, not inside a folder.
    expect(rows[2]).toMatchObject({ key: 'k:core/nodes', depth: 0, expandable: true });
    const folders = rows.filter(r => r.key.startsWith('g:'));
    expect(folders.every(r => r.depth === 0 && r.expandable && !r.expanded)).toBe(true);
    expect(folders[0]).toMatchObject({ title: 'Workloads', accessories: '2 items' });
    expect(nodes.get(rows.find(r => r.title === 'Helm')!.key)).toEqual({
      type: 'page',
      page: 'helm'
    });
  });

  it('opens a folder to its kinds, in benPocket order and with its names', () => {
    const { rows } = buildKubeRows(
      ALL,
      { ...closed, expanded: new Set(['g:workloads', 'g:network', 'g:custom']) },
      '',
      false
    );
    expect(titles(rows)).toEqual([
      'Cluster Overview',
      'Applications',
      'Nodes',
      'Workloads',
      'Pods',
      'Deployments',
      'Network',
      'Port Forwarding',
      'Helm',
      'Custom Resources',
      'Widgets.example.com'
    ]);
    expect(rows[4]).toMatchObject({ depth: 1, expandable: true, expanded: false });
    expect(rows.find(r => r.title === 'Port Forwarding')).toMatchObject({ depth: 1 });
  });

  it('puts Namespaces and Events after the folders, and Access Control after Helm', () => {
    const NS = info('', 'namespaces', 'Namespace', false);
    const EV = info('', 'events', 'Event');
    const SA = info('', 'serviceaccounts', 'ServiceAccount');
    const { rows } = buildKubeRows(browsableResources([POD, NODE, NS, EV, SA]), closed, '', false);
    expect(titles(rows)).toEqual([
      'Cluster Overview',
      'Applications',
      'Nodes',
      'Workloads',
      'Network',
      'Namespaces',
      'Events',
      'Helm',
      'Access Control'
    ]);
  });

  it('lists the objects of a kind that is open, with their status, and remembers where each came from', () => {
    const state: KubeTreeState = {
      expanded: new Set(['g:workloads', 'k:core/pods']),
      contents: {
        [kindKey(POD)]: {
          status: 'ready',
          table: table(POD, [
            ['api-1', 'Running', 'payments'],
            ['db-0', 'Pending', 'payments']
          ])
        }
      }
    };
    const { rows, nodes } = buildKubeRows(ALL, state, '', true);
    const objects = rows.filter(r => r.depth === 2);
    // One line per row: the namespace rides with the status, never as a second line.
    expect(objects.map(r => [r.title, r.subtitle, r.accessories])).toEqual([
      ['api-1', undefined, 'payments · Running'],
      ['db-0', undefined, 'payments · Pending']
    ]);
    expect(nodes.get(objects[0].key)).toMatchObject({
      type: 'object',
      ref: { name: 'api-1', namespace: 'payments' }
    });
    expect(rows.find(r => r.key === 'k:core/pods')).toMatchObject({
      expanded: true,
      accessories: '2'
    });
  });

  it('keeps Nodes and Namespaces in the tree whichever namespace is chosen (UAT K-18)', () => {
    const resources = browsableResources([POD, NODE, NAMESPACE]);
    for (const showNamespace of [true, false]) {
      const { rows } = buildKubeRows(resources, closed, '', showNamespace);
      expect(titles(rows)).toContain('Nodes');
      expect(titles(rows)).toContain('Namespaces');
    }
  });

  it('does not repeat the namespace when the tree is scoped to one', () => {
    const state: KubeTreeState = {
      expanded: new Set(['g:workloads', 'k:core/pods']),
      contents: {
        [kindKey(POD)]: { status: 'ready', table: table(POD, [['api-1', 'Running', 'payments']]) }
      }
    };
    expect(buildKubeRows(ALL, state, '', false).rows.find(r => r.depth === 2)!.accessories).toBe(
      'Running'
    );
  });

  it('says so while a kind loads, and when the account may not list it', () => {
    const open = new Set(['g:workloads', 'k:core/pods', 'k:apps/deployments']);
    const { rows } = buildKubeRows(
      ALL,
      {
        expanded: open,
        contents: {
          [kindKey(POD)]: { status: 'loading' },
          [kindKey(DEPLOY)]: { status: 'error', error: 'Forbidden' }
        }
      },
      '',
      false
    );
    expect(rows.find(r => r.key === 'k:core/pods')!.accessories).toBe('Loading…');
    expect(rows.find(r => r.key === 'k:apps/deployments')!.accessories).toBe('Not allowed');
  });

  it('marks a count as a lower bound when the list was cut short', () => {
    const cut = {
      ...table(POD, [
        ['a', 'Running'],
        ['b', 'Running']
      ]),
      remaining: 98
    };
    const { rows } = buildKubeRows(
      ALL,
      {
        expanded: new Set(['g:workloads']),
        contents: { [kindKey(POD)]: { status: 'ready', table: cut } }
      },
      '',
      false
    );
    expect(rows.find(r => r.key === 'k:core/pods')!.accessories).toBe('≥ 100');
  });

  describe('with a query', () => {
    it('matches page rows when their title matches, and hides them when it does not', () => {
      const over = buildKubeRows(ALL, closed, 'over', false);
      expect(titles(over.rows)).toEqual(['Cluster Overview']);
      expect(over.nodes.get(over.rows[0].key)).toEqual({ type: 'page', page: 'overview' });

      const app = buildKubeRows(ALL, closed, 'applications', false);
      expect(titles(app.rows)).toEqual(['Applications']);

      const nonMatching = buildKubeRows(ALL, closed, 'deploy', false);
      expect(titles(nonMatching.rows)).toEqual(['Workloads', 'Deployments']);
    });

    it('keeps the kinds whose name matches, opened, and drops the empty groups', () => {
      const { rows } = buildKubeRows(ALL, closed, 'deploy', false);
      expect(titles(rows)).toEqual(['Workloads', 'Deployments']);
      expect(rows[0].expanded).toBe(true);
      expect(rows[1].match).toBe('deploy');
    });

    it('finds objects of the kinds that have been opened, and opens the kind that holds them', () => {
      const state: KubeTreeState = {
        expanded: new Set(),
        contents: {
          [kindKey(POD)]: {
            status: 'ready',
            table: table(POD, [
              ['api-1', 'Running'],
              ['db-0', 'Running']
            ])
          }
        }
      };
      const { rows } = buildKubeRows(ALL, state, 'db', false);
      expect(titles(rows)).toEqual(['Workloads', 'Pods', 'db-0']);
    });

    it('needs every word to be found, in the name, the kind or the namespace', () => {
      const state: KubeTreeState = {
        expanded: new Set(),
        contents: {
          [kindKey(POD)]: {
            status: 'ready',
            table: table(POD, [
              ['api-1', 'Running', 'payments'],
              ['api-2', 'Running', 'checkout']
            ])
          }
        }
      };
      expect(
        titles(buildKubeRows(ALL, state, 'api payments', true).rows.filter(r => r.depth === 2))
      ).toEqual(['api-1']);
      expect(buildKubeRows(ALL, state, 'zzz', true).rows).toEqual([]);
    });
  });
});

describe('kubeKindTitle', () => {
  const info = (resource: string, kind: string, group = '') =>
    ({
      group,
      version: 'v1',
      resource,
      kind,
      singular: '',
      namespaced: true,
      verbs: [],
      shortNames: []
    }) as KubeResourceInfo;

  it("writes a plural in the kind's own capitals", () => {
    expect(kubeKindTitle(info('pods', 'Pod'))).toBe('Pods');
    expect(
      kubeKindTitle(info('horizontalpodautoscalers', 'HorizontalPodAutoscaler', 'autoscaling'))
    ).toBe('HorizontalPodAutoscalers');
    expect(kubeKindTitle(info('poddisruptionbudgets', 'PodDisruptionBudget', 'policy'))).toBe(
      'PodDisruptionBudgets'
    );
    expect(kubeKindTitle(info('networkpolicies', 'NetworkPolicy', 'networking.k8s.io'))).toBe(
      'NetworkPolicies'
    );
    expect(kubeKindTitle(info('ingresses', 'Ingress', 'networking.k8s.io'))).toBe('Ingresses');
  });

  it('does not borrow a one-letter kind for a resource that shares nothing with it', () => {
    expect(kubeKindTitle(info('gadgets', 'A', 'example.com'))).toBe('Gadgets.example.com');
  });

  it('falls back to the resource name when the kind is not the same word', () => {
    expect(kubeKindTitle(info('widgets', 'Gadget', 'example.com'))).toBe('Widgets.example.com');
  });
});
