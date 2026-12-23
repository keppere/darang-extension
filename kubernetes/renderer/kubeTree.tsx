import type { ReactNode } from 'react';
import {
  Blocks,
  Boxes,
  Cable,
  Database,
  Gauge,
  Globe,
  Layers,
  Package,
  Settings,
  ShieldCheck,
  Server
} from 'lucide-react';
import type {
  KubeObjectRef,
  KubeResourceInfo,
  KubeTableResult
} from '@ext/kubernetes/shared/types';
import {
  KUBE_GROUP_LABELS,
  kubeGroupOf,
  type KubeResourceGroupId
} from '@ext/kubernetes/shared/kubeResources';
import type { LauncherRow } from '@host/renderer/launcherApps';
import { KubeKindIcon } from './kubeIcons';
import type { ApplicationGroup } from './applications';

/** What a row of the cluster's tree stands for. */
export type KubeNode =
  | { type: 'page'; page: KubePageId }
  | { type: 'group'; group: KubeResourceGroupId; kinds: KubeResourceInfo[] }
  | { type: 'application'; app: TreeApplication }
  | { type: 'kind'; info: KubeResourceInfo }
  | {
      type: 'object';
      info: KubeResourceInfo;
      ref: KubeObjectRef;
      /** The row of the list this object came from, with the columns that went with it. */
      cells: Array<string | number | boolean | null>;
      columns: KubeTableResult['columns'];
    };

/** An application as the tree keeps it: what its row and its detail pane say, not the workloads it was made of. */
export type TreeApplication = Pick<
  ApplicationGroup,
  | 'key'
  | 'instance'
  | 'application'
  | 'namespace'
  | 'managedBy'
  | 'version'
  | 'workloads'
  | 'ready'
  | 'status'
  | 'labelSelector'
>;

/** What the Applications row holds once it is open. */
export type ApplicationsContents =
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'ready'; apps: TreeApplication[] };

export type KindContents =
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'ready'; table: KubeTableResult };

export interface KubeTreeState {
  expanded: ReadonlySet<string>;
  /** What each expanded kind holds, by {@link kindKey}. */
  contents: Readonly<Record<string, KindContents | undefined>>;
  /** The applications, once the Applications row has been opened. */
  applications?: ApplicationsContents;
}

/** The rows of the tree that open a page of their own, not a list of a kind. */
export type KubePageId = 'overview' | 'applications' | 'helm' | 'forwards';

export const KUBE_PAGE_TITLES: Record<KubePageId, string> = {
  overview: 'Cluster Overview',
  applications: 'Applications',
  helm: 'Helm',
  forwards: 'Port Forwarding'
};

const PAGE_ICONS: Record<KubePageId, ReactNode> = {
  overview: <Gauge size={13} />,
  applications: <Layers size={13} />,
  helm: <Package size={13} />,
  forwards: <Cable size={13} />
};

const GROUP_ICONS: Partial<Record<KubeResourceGroupId, ReactNode>> = {
  workloads: <Boxes size={13} />,
  config: <Settings size={13} />,
  network: <Globe size={13} />,
  storage: <Database size={13} />,
  access: <ShieldCheck size={13} />,
  custom: <Blocks size={13} />,
  cluster: <Server size={13} />
};

export const pageRowKey = (page: KubePageId) => `p:${page}`;
export const applicationRowKey = (app: Pick<TreeApplication, 'namespace' | 'instance'>) =>
  `a:${app.namespace}/${app.instance}`;
export const kindKey = (info: Pick<KubeResourceInfo, 'group' | 'resource'>) =>
  `${info.group || 'core'}/${info.resource}`;
export const groupRowKey = (group: KubeResourceGroupId) => `g:${group}`;
export const kindRowKey = (info: Pick<KubeResourceInfo, 'group' | 'resource'>) =>
  `k:${kindKey(info)}`;
export const objectRowKey = (
  info: Pick<KubeResourceInfo, 'group' | 'resource'>,
  ref: KubeObjectRef
) => `o:${kindKey(info)}/${ref.namespace ?? ''}/${ref.name}`;

/** The column a status can be read from, in the order of how telling each is. */
const STATUS_COLUMNS = ['Status', 'Phase', 'Ready', 'Available', 'Type'];

function statusOf(
  columns: KubeTableResult['columns'],
  cells: Array<string | number | boolean | null>
) {
  for (const name of STATUS_COLUMNS) {
    const at = columns.findIndex(c => c.name === name);
    if (at >= 0 && cells[at] !== null && cells[at] !== '') return String(cells[at]);
  }
  return undefined;
}

/** What a row says beside its name: the parts that are there, on the one line the row has (never a subtitle). */
function oneLine(...parts: Array<string | undefined>): string | undefined {
  const said = parts.filter((part): part is string => !!part);
  return said.length > 0 ? said.join(' · ') : undefined;
}

/** Every term has to be found somewhere in what the row says. */
function matches(haystack: string, terms: string[]): boolean {
  const text = haystack.toLowerCase();
  return terms.every(term => text.includes(term));
}

/**
 * The cluster's tree as rows: groups, the kinds in them, and — for a kind that is open — its objects.
 *
 * With a query, groups and kinds that have nothing to show drop out, and the rest are opened so the
 * matches are visible. Objects can only match once their kind has been opened (listed); the launcher's
 * search is what covers a whole cluster.
 */
export function buildKubeRows(
  resources: readonly KubeResourceInfo[],
  state: KubeTreeState,
  query: string,
  /** Whether the namespace of an object is worth saying (when looking across all of them). */
  showNamespace: boolean
): { rows: LauncherRow[]; nodes: Map<string, KubeNode> } {
  const rows: LauncherRow[] = [];
  const nodes = new Map<string, KubeNode>();
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const searching = terms.length > 0;

  const pageRow = (page: KubePageId, depth: number): LauncherRow[] => {
    const title = KUBE_PAGE_TITLES[page];
    const key = pageRowKey(page);
    const holder = page === 'applications' ? state.applications : undefined;
    const apps =
      holder?.status === 'ready'
        ? holder.apps.filter(
            app =>
              !searching || matches(`${app.instance} ${app.application} ${app.namespace}`, terms)
          )
        : [];
    if (searching && !matches(title, terms) && apps.length === 0) return [];
    nodes.set(key, { type: 'page', page });
    const row: LauncherRow = {
      key,
      title,
      depth,
      icon: PAGE_ICONS[page],
      ...(searching ? { match: terms[0] } : {})
    };
    if (page !== 'applications') return [row];

    // Applications opens onto the applications, as a kind opens onto its objects.
    const open = state.expanded.has(key) || (searching && apps.length > 0);
    row.expandable = true;
    row.expanded = open;
    row.accessories =
      holder?.status === 'loading'
        ? 'Loading…'
        : holder?.status === 'error'
          ? 'Not allowed'
          : holder?.status === 'ready'
            ? String(holder.apps.length)
            : undefined;
    if (!open) return [row];
    return [
      row,
      ...apps.map(app => {
        const appKey = applicationRowKey(app);
        nodes.set(appKey, { type: 'application', app });
        return {
          key: appKey,
          title: app.instance,
          depth: depth + 1,
          icon: PAGE_ICONS.applications,
          accessories: oneLine(showNamespace ? app.namespace : undefined, app.status),
          ...(searching ? { match: terms[0] } : {})
        } satisfies LauncherRow;
      })
    ];
  };

  /** A kind's row, and — when it is open — its objects, one level deeper. */
  const kindRows = (info: KubeResourceInfo, depth: number): LauncherRow[] => {
    const key = kindRowKey(info);
    const contents = state.contents[kindKey(info)];
    const objects: LauncherRow[] = [];

    if (contents?.status === 'ready') {
      const { table } = contents;
      table.rows.forEach((cells, index) => {
        const ref = table.refs[index];
        const name = ref.name;
        if (searching && !matches(`${name} ${info.kind} ${ref.namespace ?? ''}`, terms)) return;
        const row: LauncherRow = {
          key: objectRowKey(info, ref),
          title: name,
          depth: depth + 1,
          icon: <KubeKindIcon kind={info.kind} group={info.group} size={13} />,
          accessories: oneLine(
            showNamespace ? ref.namespace : undefined,
            statusOf(table.columns, cells)
          ),
          ...(searching ? { match: terms[0] } : {})
        };
        nodes.set(row.key, { type: 'object', info, ref, cells, columns: table.columns });
        objects.push(row);
      });
    }

    const title = kubeTreeLabel(info);
    const kindMatches =
      !searching ||
      matches(`${title} ${info.kind} ${info.resource} ${(info.shortNames ?? []).join(' ')}`, terms);
    if (searching && !kindMatches && objects.length === 0) return [];

    const open = state.expanded.has(key) || (searching && objects.length > 0);
    const row: LauncherRow = {
      key,
      title,
      depth,
      expandable: true,
      expanded: open,
      icon: <KubeKindIcon kind={info.kind} group={info.group} size={13} />,
      accessories:
        contents?.status === 'loading'
          ? 'Loading…'
          : contents?.status === 'error'
            ? 'Not allowed'
            : contents?.status === 'ready'
              ? `${contents.table.remaining ? '≥ ' : ''}${contents.table.rows.length + (contents.table.remaining ?? 0)}`
              : undefined,
      ...(searching ? { match: terms[0] } : {})
    };
    nodes.set(key, { type: 'kind', info });
    return open ? [row, ...objects] : [row];
  };

  const byGroup = new Map<KubeResourceGroupId, KubeResourceInfo[]>();
  for (const info of resources) {
    const group = kubeGroupOf(info);
    byGroup.set(group, [...(byGroup.get(group) ?? []), info]);
  }
  const topKinds = byGroup.get('top') ?? [];
  const isNodes = (info: KubeResourceInfo) => info.resource === 'nodes' && !info.group;

  /** A folder of kinds (and the pages that belong with them), or nothing when there is nothing to show. */
  const groupRows = (group: KubeResourceGroupId, pages: KubePageId[] = []): LauncherRow[] => {
    const kinds = byGroup.get(group) ?? [];
    const inside = [
      ...kinds.flatMap(info => kindRows(info, 1)),
      ...pages.flatMap(page => pageRow(page, 1))
    ];
    if (inside.length === 0) return [];
    const key = groupRowKey(group);
    const open = state.expanded.has(key) || searching;
    nodes.set(key, { type: 'group', group, kinds });
    const row: LauncherRow = {
      key,
      title: KUBE_GROUP_LABELS[group],
      depth: 0,
      expandable: true,
      expanded: open,
      icon: GROUP_ICONS[group],
      accessories: `${kinds.length + pages.length} item${kinds.length + pages.length === 1 ? '' : 's'}`
    };
    return open ? [row, ...inside] : [row];
  };

  // benPocket's sidebar: the cluster's pages, Nodes, the folders of kinds, with Namespaces and Events, then Helm
  // and access control between them, as it lays them out.
  rows.push(
    ...pageRow('overview', 0),
    ...pageRow('applications', 0),
    ...topKinds.filter(isNodes).flatMap(info => kindRows(info, 0)),
    ...groupRows('workloads'),
    ...groupRows('config'),
    ...groupRows('network', ['forwards']),
    ...groupRows('storage'),
    ...topKinds.filter(info => !isNodes(info)).flatMap(info => kindRows(info, 0)),
    ...pageRow('helm', 0),
    ...groupRows('access'),
    ...groupRows('custom'),
    ...groupRows('cluster')
  );
  return { rows, nodes };
}

export const TREE_LABELS: Record<string, string> = {
  'core/nodes': 'Nodes',
  'core/namespaces': 'Namespaces',
  'core/events': 'Events',
  'core/pods': 'Pods',
  'apps/deployments': 'Deployments',
  'apps/daemonsets': 'Daemon Sets',
  'apps/statefulsets': 'Stateful Sets',
  'apps/replicasets': 'Replica Sets',
  'batch/jobs': 'Jobs',
  'batch/cronjobs': 'Cron Jobs',
  'core/replicationcontrollers': 'Replication Controllers',
  'apps/controllerrevisions': 'Controller Revisions',
  'core/podtemplates': 'Pod Templates',
  'core/configmaps': 'Config Maps',
  'core/secrets': 'Secrets',
  'core/resourcequotas': 'Resource Quotas',
  'core/limitranges': 'Limit Ranges',
  'autoscaling/horizontalpodautoscalers': 'Horizontal Pod Autoscalers',
  'policy/poddisruptionbudgets': 'Pod Disruption Budgets',
  'scheduling.k8s.io/priorityclasses': 'Priority Classes',
  'node.k8s.io/runtimeclasses': 'Runtime Classes',
  'coordination.k8s.io/leases': 'Leases',
  'admissionregistration.k8s.io/mutatingwebhookconfigurations': 'Mutating Webhook Configurations',
  'admissionregistration.k8s.io/validatingwebhookconfigurations':
    'Validating Webhook Configurations',
  'core/services': 'Services',
  'discovery.k8s.io/endpointslices': 'Endpoint Slices',
  'core/endpoints': 'Endpoints',
  'networking.k8s.io/ingresses': 'Ingresses',
  'networking.k8s.io/ingressclasses': 'Ingress Classes',
  'networking.k8s.io/networkpolicies': 'Network Policies',
  'core/persistentvolumeclaims': 'Persistent Volume Claims',
  'core/persistentvolumes': 'Persistent Volumes',
  'storage.k8s.io/storageclasses': 'Storage Classes',
  'core/serviceaccounts': 'Service Accounts',
  'rbac.authorization.k8s.io/clusterroles': 'Cluster Roles',
  'rbac.authorization.k8s.io/roles': 'Roles',
  'rbac.authorization.k8s.io/clusterrolebindings': 'Cluster Role Bindings',
  'rbac.authorization.k8s.io/rolebindings': 'Role Bindings',
  'apiextensions.k8s.io/customresourcedefinitions': 'Custom Resource Definitions'
};

/** What a kind is called in the tree: benPocket's names for the kinds it lists, `kubeKindTitle` for the rest. */
export function kubeTreeLabel(info: KubeResourceInfo): string {
  return TREE_LABELS[kindKey(info)] ?? kubeKindTitle(info);
}

/**
 * The resource's plural name in the kind's own capitals: the API gives `horizontalpodautoscalers` and the kind
 * `HorizontalPodAutoscaler`, and the title is `HorizontalPodAutoscalers`. Where they do not line up, the
 * resource name is capitalised.
 */
function pluralTitle({ resource, kind }: Pick<KubeResourceInfo, 'resource' | 'kind'>): string {
  const capitalised = resource.charAt(0).toUpperCase() + resource.slice(1);
  if (!kind) return capitalised;
  let same = 0;
  while (
    same < resource.length &&
    same < kind.length &&
    resource[same] === kind[same].toLowerCase()
  ) {
    same++;
  }
  // The plural is the kind plus an ending (`s`, `es`), or with its last letter changed (`y` to `ies`): anything
  // else is not the same word, and does not borrow the kind's capitals.
  return same > 0 && same >= kind.length - 1
    ? kind.slice(0, same) + resource.slice(same)
    : capitalised;
}

/** `Deployments`, `Pods`, `certificates.cert-manager.io` — a plural title, with the group only where it tells kinds apart. */
export function kubeKindTitle(info: KubeResourceInfo): string {
  const plural = pluralTitle(info);
  return kubeGroupOf(info) === 'custom' && info.group ? `${plural}.${info.group}` : plural;
}
