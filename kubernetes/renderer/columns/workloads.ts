import type { KubeKindColumns } from './types';
import {
  computeContainerReady,
  computeControlledBy,
  computePodRestarts,
  computePodStatus,
  formatAge
} from './workloads.helpers';

/** Pods, Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs and CronJobs. */
export const WORKLOAD_COLUMNS: KubeKindColumns[] = [
  // ── Pod ──────────────────────────────────────────────────────────
  {
    group: '',
    resource: 'pods',
    columns: [
      {
        header: 'Name',
        value: obj =>
          typeof (obj.metadata as { name?: unknown })?.name === 'string'
            ? (obj.metadata as { name: string }).name
            : ''
      },
      // Not benPocket's place (after QoS): a Pods list is opened to see what is wrong, so Status sits next to Name, where a window of any
      // width shows it. Every other column keeps benPocket's order.
      { header: 'Status', type: 'status', value: obj => computePodStatus(obj) },
      {
        header: 'Namespace',
        value: obj =>
          typeof (obj.metadata as { namespace?: unknown })?.namespace === 'string'
            ? (obj.metadata as { namespace: string }).namespace
            : ''
      },
      { header: 'CPU', type: 'cpu', value: () => null },
      { header: 'Memory', type: 'memory', value: () => null },
      { header: 'Container', value: obj => computeContainerReady(obj) },
      { header: 'Restarts', type: 'number', value: obj => computePodRestarts(obj) },
      {
        header: 'Controlled By',
        value: obj => computeControlledBy(obj),
        link: obj => {
          const owners = (obj.metadata as { ownerReferences?: Array<Record<string, unknown>> })
            ?.ownerReferences;
          const owner = Array.isArray(owners) ? owners[0] : undefined;
          if (typeof owner?.kind !== 'string' || typeof owner?.name !== 'string') return null;
          const namespace = (obj.metadata as { namespace?: string })?.namespace;
          return {
            kind: owner.kind,
            name: owner.name,
            ...(typeof owner.apiVersion === 'string' ? { apiVersion: owner.apiVersion } : {}),
            ...(namespace ? { namespace } : {})
          };
        }
      },
      {
        header: 'Node',
        value: obj =>
          typeof (obj.spec as { nodeName?: unknown })?.nodeName === 'string'
            ? (obj.spec as { nodeName: string }).nodeName
            : null,
        link: obj => {
          const node = (obj.spec as { nodeName?: unknown })?.nodeName;
          return typeof node === 'string' && node ? { kind: 'Node', name: node } : null;
        }
      },
      {
        header: 'QoS',
        value: obj =>
          typeof (obj.status as { qosClass?: unknown })?.qosClass === 'string'
            ? (obj.status as { qosClass: string }).qosClass
            : null
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          typeof (obj.metadata as { creationTimestamp?: unknown })?.creationTimestamp === 'string'
            ? (obj.metadata as { creationTimestamp: string }).creationTimestamp
            : null
      }
    ]
  },

  // ── Deployment ───────────────────────────────────────────────────
  {
    group: 'apps',
    resource: 'deployments',
    columns: [
      {
        header: 'Name',
        value: obj =>
          typeof (obj.metadata as { name?: unknown })?.name === 'string'
            ? (obj.metadata as { name: string }).name
            : ''
      },
      {
        header: 'Namespace',
        value: obj =>
          typeof (obj.metadata as { namespace?: unknown })?.namespace === 'string'
            ? (obj.metadata as { namespace: string }).namespace
            : ''
      },
      {
        header: 'Pods',
        value: obj => {
          const ready =
            typeof (obj.status as { readyReplicas?: unknown })?.readyReplicas === 'number'
              ? (obj.status as { readyReplicas: number }).readyReplicas
              : 0;
          const replicas =
            typeof (obj.spec as { replicas?: unknown })?.replicas === 'number'
              ? (obj.spec as { replicas: number }).replicas
              : 0;
          return `${ready}/${replicas}`;
        }
      },
      {
        header: 'Replicas',
        type: 'number',
        value: obj =>
          typeof (obj.spec as { replicas?: unknown })?.replicas === 'number'
            ? (obj.spec as { replicas: number }).replicas
            : 0
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          typeof (obj.metadata as { creationTimestamp?: unknown })?.creationTimestamp === 'string'
            ? (obj.metadata as { creationTimestamp: string }).creationTimestamp
            : null
      },
      {
        header: 'Status',
        type: 'status',
        value: obj => {
          const ready =
            typeof (obj.status as { readyReplicas?: unknown })?.readyReplicas === 'number'
              ? (obj.status as { readyReplicas: number }).readyReplicas
              : 0;
          const replicas =
            typeof (obj.spec as { replicas?: unknown })?.replicas === 'number'
              ? (obj.spec as { replicas: number }).replicas
              : 0;
          return replicas > 0 && ready === replicas ? 'Running' : 'Pending';
        }
      }
    ]
  },

  // ── StatefulSet ──────────────────────────────────────────────────
  {
    group: 'apps',
    resource: 'statefulsets',
    columns: [
      {
        header: 'Name',
        value: obj =>
          typeof (obj.metadata as { name?: unknown })?.name === 'string'
            ? (obj.metadata as { name: string }).name
            : ''
      },
      {
        header: 'Namespace',
        value: obj =>
          typeof (obj.metadata as { namespace?: unknown })?.namespace === 'string'
            ? (obj.metadata as { namespace: string }).namespace
            : ''
      },
      {
        header: 'Pods',
        value: obj => {
          const ready =
            typeof (obj.status as { readyReplicas?: unknown })?.readyReplicas === 'number'
              ? (obj.status as { readyReplicas: number }).readyReplicas
              : 0;
          const replicas =
            typeof (obj.spec as { replicas?: unknown })?.replicas === 'number'
              ? (obj.spec as { replicas: number }).replicas
              : 0;
          return `${ready}/${replicas}`;
        }
      },
      {
        header: 'Replicas',
        type: 'number',
        value: obj =>
          typeof (obj.spec as { replicas?: unknown })?.replicas === 'number'
            ? (obj.spec as { replicas: number }).replicas
            : 0
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          typeof (obj.metadata as { creationTimestamp?: unknown })?.creationTimestamp === 'string'
            ? (obj.metadata as { creationTimestamp: string }).creationTimestamp
            : null
      }
    ]
  },

  // ── DaemonSet ────────────────────────────────────────────────────
  {
    group: 'apps',
    resource: 'daemonsets',
    columns: [
      {
        header: 'Name',
        value: obj =>
          typeof (obj.metadata as { name?: unknown })?.name === 'string'
            ? (obj.metadata as { name: string }).name
            : ''
      },
      {
        header: 'Namespace',
        value: obj =>
          typeof (obj.metadata as { namespace?: unknown })?.namespace === 'string'
            ? (obj.metadata as { namespace: string }).namespace
            : ''
      },
      {
        header: 'Desired',
        type: 'number',
        value: obj =>
          typeof (obj.status as { desiredNumberScheduled?: unknown })?.desiredNumberScheduled ===
          'number'
            ? (obj.status as { desiredNumberScheduled: number }).desiredNumberScheduled
            : 0
      },
      {
        header: 'Current',
        type: 'number',
        value: obj =>
          typeof (obj.status as { currentNumberScheduled?: unknown })?.currentNumberScheduled ===
          'number'
            ? (obj.status as { currentNumberScheduled: number }).currentNumberScheduled
            : 0
      },
      {
        header: 'Ready',
        type: 'number',
        value: obj =>
          typeof (obj.status as { numberReady?: unknown })?.numberReady === 'number'
            ? (obj.status as { numberReady: number }).numberReady
            : 0
      },
      {
        header: 'Up-to-date',
        type: 'number',
        value: obj =>
          typeof (obj.status as { updatedNumberScheduled?: unknown })?.updatedNumberScheduled ===
          'number'
            ? (obj.status as { updatedNumberScheduled: number }).updatedNumberScheduled
            : 0
      },
      {
        header: 'Available',
        type: 'number',
        value: obj =>
          typeof (obj.status as { numberAvailable?: unknown })?.numberAvailable === 'number'
            ? (obj.status as { numberAvailable: number }).numberAvailable
            : 0
      },
      {
        header: 'Node Selector',
        value: obj => {
          const sel = (
            obj.spec as { template?: { spec?: { nodeSelector?: Record<string, string> } } }
          )?.template?.spec?.nodeSelector;
          if (!sel || typeof sel !== 'object') return '-';
          const entries = Object.entries(sel).map(([k, v]) => `${k}=${v}`);
          return entries.length > 0 ? entries.join(', ') : '-';
        }
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          typeof (obj.metadata as { creationTimestamp?: unknown })?.creationTimestamp === 'string'
            ? (obj.metadata as { creationTimestamp: string }).creationTimestamp
            : null
      }
    ]
  },

  // ── ReplicaSet ───────────────────────────────────────────────────
  {
    group: 'apps',
    resource: 'replicasets',
    columns: [
      {
        header: 'Name',
        value: obj =>
          typeof (obj.metadata as { name?: unknown })?.name === 'string'
            ? (obj.metadata as { name: string }).name
            : ''
      },
      {
        header: 'Namespace',
        value: obj =>
          typeof (obj.metadata as { namespace?: unknown })?.namespace === 'string'
            ? (obj.metadata as { namespace: string }).namespace
            : ''
      },
      {
        header: 'Desired',
        type: 'number',
        value: obj =>
          typeof (obj.spec as { replicas?: unknown })?.replicas === 'number'
            ? (obj.spec as { replicas: number }).replicas
            : 0
      },
      {
        header: 'Current',
        type: 'number',
        value: obj =>
          typeof (obj.status as { replicas?: unknown })?.replicas === 'number'
            ? (obj.status as { replicas: number }).replicas
            : 0
      },
      {
        header: 'Ready',
        type: 'number',
        value: obj =>
          typeof (obj.status as { readyReplicas?: unknown })?.readyReplicas === 'number'
            ? (obj.status as { readyReplicas: number }).readyReplicas
            : 0
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          typeof (obj.metadata as { creationTimestamp?: unknown })?.creationTimestamp === 'string'
            ? (obj.metadata as { creationTimestamp: string }).creationTimestamp
            : null
      }
    ]
  },

  // ── Job ──────────────────────────────────────────────────────────
  {
    group: 'batch',
    resource: 'jobs',
    columns: [
      {
        header: 'Name',
        value: obj =>
          typeof (obj.metadata as { name?: unknown })?.name === 'string'
            ? (obj.metadata as { name: string }).name
            : ''
      },
      {
        header: 'Namespace',
        value: obj =>
          typeof (obj.metadata as { namespace?: unknown })?.namespace === 'string'
            ? (obj.metadata as { namespace: string }).namespace
            : ''
      },
      {
        header: 'Completions',
        value: obj => {
          const succeeded =
            typeof (obj.status as { succeeded?: unknown })?.succeeded === 'number'
              ? (obj.status as { succeeded: number }).succeeded
              : 0;
          const desired =
            typeof (obj.spec as { completions?: unknown })?.completions === 'number'
              ? (obj.spec as { completions: number }).completions
              : 1;
          return `${succeeded}/${desired}`;
        }
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          typeof (obj.metadata as { creationTimestamp?: unknown })?.creationTimestamp === 'string'
            ? (obj.metadata as { creationTimestamp: string }).creationTimestamp
            : null
      },
      {
        header: 'Conditions',
        type: 'status',
        value: obj => {
          const status =
            (obj.status as {
              succeeded?: number;
              failed?: number;
              conditions?: Array<{ type?: string; status?: string }>;
            }) || {};
          const succeeded = typeof status.succeeded === 'number' ? status.succeeded : 0;
          const failed = typeof status.failed === 'number' ? status.failed : 0;
          const conditions = Array.isArray(status.conditions) ? status.conditions : [];
          return (
            conditions
              .filter(c => c && c.status === 'True')
              .map(c => c.type)
              .filter(Boolean)
              .join(', ') || (succeeded > 0 ? 'Complete' : failed > 0 ? 'Failed' : 'Running')
          );
        }
      }
    ]
  },

  // ── CronJob ──────────────────────────────────────────────────────
  {
    group: 'batch',
    resource: 'cronjobs',
    columns: [
      {
        header: 'Name',
        value: obj =>
          typeof (obj.metadata as { name?: unknown })?.name === 'string'
            ? (obj.metadata as { name: string }).name
            : ''
      },
      {
        header: 'Namespace',
        value: obj =>
          typeof (obj.metadata as { namespace?: unknown })?.namespace === 'string'
            ? (obj.metadata as { namespace: string }).namespace
            : ''
      },
      {
        header: 'Schedule',
        value: obj =>
          typeof (obj.spec as { schedule?: unknown })?.schedule === 'string' &&
          (obj.spec as { schedule: string }).schedule
            ? (obj.spec as { schedule: string }).schedule
            : '-'
      },
      {
        header: 'Suspend',
        value: obj => String((obj.spec as { suspend?: unknown })?.suspend ?? false)
      },
      {
        header: 'Active',
        type: 'number',
        value: obj => {
          const active = (obj.status as { active?: unknown })?.active;
          return Array.isArray(active) ? active.length : 0;
        }
      },
      {
        header: 'Last schedule',
        value: (obj, ctx) => {
          const lastTime = (obj.status as { lastScheduleTime?: unknown })?.lastScheduleTime;
          return typeof lastTime === 'string' && lastTime ? formatAge(lastTime, ctx.now) : '-';
        }
      },
      {
        header: 'Next execution',
        value: obj => ((obj.spec as { suspend?: unknown })?.suspend ? 'N/A' : '-')
      },
      {
        header: 'Time zone',
        value: obj =>
          typeof (obj.spec as { timeZone?: unknown })?.timeZone === 'string' &&
          (obj.spec as { timeZone: string }).timeZone
            ? (obj.spec as { timeZone: string }).timeZone
            : '-'
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          typeof (obj.metadata as { creationTimestamp?: unknown })?.creationTimestamp === 'string'
            ? (obj.metadata as { creationTimestamp: string }).creationTimestamp
            : null
      }
    ]
  }
];
