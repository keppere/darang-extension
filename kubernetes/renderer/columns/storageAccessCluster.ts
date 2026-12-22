import type { KubeLinkTarget, KubeKindColumns, KubeObject } from './types';
import {
  formatCapacity,
  getNodeConditions,
  getNodeRoles,
  parseK8sCapacity,
  safeString
} from './storageAccessCluster.helpers';

/** Storage, access control and cluster kinds (PVCs, PVs, StorageClasses, ServiceAccounts, Roles …, Nodes, Namespaces, Events). */
/** A volume or claim's StorageClass, when it names one. */
const storageClassLink = (obj: KubeObject): KubeLinkTarget | null => {
  const name = (obj.spec as KubeObject | undefined)?.storageClassName;
  return typeof name === 'string' && name
    ? { kind: 'StorageClass', apiVersion: 'storage.k8s.io/v1', name }
    : null;
};

export const STORAGE_ACCESS_CLUSTER_COLUMNS: KubeKindColumns[] = [
  // 1. PersistentVolumeClaim
  {
    group: '',
    resource: 'persistentvolumeclaims',
    columns: [
      {
        header: 'Name',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.name)
      },
      {
        header: 'Namespace',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.namespace)
      },
      {
        header: 'Storage class',
        value: (obj: KubeObject) =>
          safeString((obj.spec as KubeObject | undefined)?.storageClassName, '—'),
        link: storageClassLink
      },
      {
        header: 'Size',
        value: (obj: KubeObject) => {
          const status = obj.status as KubeObject | undefined;
          const statusCapacity = status?.capacity as KubeObject | undefined;
          const spec = obj.spec as KubeObject | undefined;
          const resources = spec?.resources as KubeObject | undefined;
          const requests = resources?.requests as KubeObject | undefined;
          return safeString(statusCapacity?.storage ?? requests?.storage, '—');
        }
      },
      {
        header: 'Pods',
        value: () => '—'
      },
      {
        header: 'Age',
        type: 'age',
        value: (obj: KubeObject) =>
          ((obj.metadata as KubeObject | undefined)?.creationTimestamp as string) ?? null
      },
      {
        header: 'Status',
        type: 'status',
        value: (obj: KubeObject) =>
          safeString((obj.status as KubeObject | undefined)?.phase, 'Unknown')
      }
    ]
  },

  // 2. PersistentVolume
  {
    group: '',
    resource: 'persistentvolumes',
    columns: [
      {
        header: 'Name',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.name)
      },
      {
        header: 'Storage Class',
        value: (obj: KubeObject) =>
          safeString((obj.spec as KubeObject | undefined)?.storageClassName, '—'),
        link: storageClassLink
      },
      {
        header: 'Capacity',
        value: (obj: KubeObject) => {
          const spec = obj.spec as KubeObject | undefined;
          const cap = spec?.capacity as KubeObject | undefined;
          return safeString(cap?.storage, '—');
        }
      },
      {
        header: 'Claim',
        value: (obj: KubeObject) => {
          const spec = obj.spec as KubeObject | undefined;
          const claimRef = spec?.claimRef as KubeObject | undefined;
          return safeString(claimRef?.name, '—');
        },
        link: (obj: KubeObject) => {
          const claimRef = (obj.spec as KubeObject | undefined)?.claimRef as KubeObject | undefined;
          return typeof claimRef?.name === 'string' && claimRef.name
            ? {
                kind: 'PersistentVolumeClaim',
                name: claimRef.name,
                ...(typeof claimRef.namespace === 'string' ? { namespace: claimRef.namespace } : {})
              }
            : null;
        }
      },
      {
        header: 'Age',
        type: 'age',
        value: (obj: KubeObject) =>
          ((obj.metadata as KubeObject | undefined)?.creationTimestamp as string) ?? null
      },
      {
        header: 'Status',
        type: 'status',
        value: (obj: KubeObject) =>
          safeString((obj.status as KubeObject | undefined)?.phase, 'Unknown')
      }
    ]
  },

  // 3. StorageClass
  {
    group: 'storage.k8s.io',
    resource: 'storageclasses',
    columns: [
      {
        header: 'Name',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.name)
      },
      {
        header: 'Provisioner',
        value: (obj: KubeObject) => safeString(obj.provisioner, '—')
      },
      {
        header: 'Reclaim Policy',
        value: (obj: KubeObject) => safeString(obj.reclaimPolicy, 'Delete')
      },
      {
        header: 'Default',
        value: (obj: KubeObject) => {
          const metadata = obj.metadata as KubeObject | undefined;
          const annotations = metadata?.annotations as Record<string, string> | undefined;
          const isDefault =
            annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true' ||
            annotations?.['storageclass.beta.kubernetes.io/is-default-class'] === 'true';
          return isDefault ? 'Yes' : '';
        }
      },
      {
        header: 'Age',
        type: 'age',
        value: (obj: KubeObject) =>
          ((obj.metadata as KubeObject | undefined)?.creationTimestamp as string) ?? null
      }
    ]
  },

  // 4. ServiceAccount
  {
    group: '',
    resource: 'serviceaccounts',
    columns: [
      {
        header: 'Name',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.name)
      },
      {
        header: 'Namespace',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.namespace)
      },
      {
        header: 'Secrets',
        type: 'number',
        value: (obj: KubeObject) => (Array.isArray(obj.secrets) ? obj.secrets.length : 0)
      },
      {
        header: 'Age',
        type: 'age',
        value: (obj: KubeObject) =>
          ((obj.metadata as KubeObject | undefined)?.creationTimestamp as string) ?? null
      }
    ]
  },

  // 5. Role
  {
    group: 'rbac.authorization.k8s.io',
    resource: 'roles',
    columns: [
      {
        header: 'Name',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.name)
      },
      {
        header: 'Namespace',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.namespace)
      },
      {
        header: 'Age',
        type: 'age',
        value: (obj: KubeObject) =>
          ((obj.metadata as KubeObject | undefined)?.creationTimestamp as string) ?? null
      }
    ]
  },

  // 6. RoleBinding
  {
    group: 'rbac.authorization.k8s.io',
    resource: 'rolebindings',
    columns: [
      {
        header: 'Name',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.name)
      },
      {
        header: 'Namespace',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.namespace)
      },
      {
        header: 'Bindings',
        value: (obj: KubeObject) => {
          const subjects = Array.isArray(obj.subjects) ? obj.subjects : [];
          if (subjects.length === 0) return '—';
          const names = subjects
            .map(s => (s && typeof s === 'object' ? (s as KubeObject).name : undefined))
            .filter((n): n is string => typeof n === 'string' && n.length > 0);
          return names.length > 0 ? names.join(', ') : '—';
        }
      },
      {
        header: 'Age',
        type: 'age',
        value: (obj: KubeObject) =>
          ((obj.metadata as KubeObject | undefined)?.creationTimestamp as string) ?? null
      }
    ]
  },

  // 7. ClusterRole
  {
    group: 'rbac.authorization.k8s.io',
    resource: 'clusterroles',
    columns: [
      {
        header: 'Name',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.name)
      },
      {
        header: 'Age',
        type: 'age',
        value: (obj: KubeObject) =>
          ((obj.metadata as KubeObject | undefined)?.creationTimestamp as string) ?? null
      }
    ]
  },

  // 8. ClusterRoleBinding
  {
    group: 'rbac.authorization.k8s.io',
    resource: 'clusterrolebindings',
    columns: [
      {
        header: 'Name',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.name)
      },
      {
        header: 'Bindings',
        value: (obj: KubeObject) => {
          const subjects = Array.isArray(obj.subjects) ? obj.subjects : [];
          if (subjects.length === 0) return '—';
          const names = subjects
            .map(s => (s && typeof s === 'object' ? (s as KubeObject).name : undefined))
            .filter((n): n is string => typeof n === 'string' && n.length > 0);
          return names.length > 0 ? names.join(', ') : '—';
        }
      },
      {
        header: 'Age',
        type: 'age',
        value: (obj: KubeObject) =>
          ((obj.metadata as KubeObject | undefined)?.creationTimestamp as string) ?? null
      }
    ]
  },

  // 9. Node
  {
    group: '',
    resource: 'nodes',
    columns: [
      {
        header: 'Name',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.name)
      },
      {
        header: 'CPU',
        type: 'cpu',
        value: () => null
      },
      {
        header: 'Memory',
        type: 'memory',
        value: () => null
      },
      {
        header: 'Disk',
        value: (obj: KubeObject) => {
          const status = obj.status as KubeObject | undefined;
          const cap = status?.capacity as Record<string, string> | undefined;
          const raw = cap?.['ephemeral-storage'] || '0';
          return formatCapacity(parseK8sCapacity(raw));
        }
      },
      {
        header: 'Taints',
        type: 'number',
        value: (obj: KubeObject) => {
          const spec = obj.spec as KubeObject | undefined;
          return Array.isArray(spec?.taints) ? spec.taints.length : 0;
        }
      },
      {
        header: 'Roles',
        value: (obj: KubeObject) => {
          const metadata = obj.metadata as KubeObject | undefined;
          return getNodeRoles(metadata?.labels as Record<string, unknown> | undefined);
        }
      },
      {
        header: 'Version',
        value: (obj: KubeObject) => {
          const status = obj.status as KubeObject | undefined;
          const nodeInfo = status?.nodeInfo as KubeObject | undefined;
          return safeString(nodeInfo?.kubeletVersion);
        }
      },
      {
        header: 'Age',
        type: 'age',
        value: (obj: KubeObject) =>
          ((obj.metadata as KubeObject | undefined)?.creationTimestamp as string) ?? null
      },
      {
        header: 'Conditions',
        type: 'status',
        value: (obj: KubeObject) => {
          const status = obj.status as KubeObject | undefined;
          return getNodeConditions(status?.conditions);
        }
      }
    ]
  },

  // 10. Namespace
  {
    group: '',
    resource: 'namespaces',
    columns: [
      {
        header: 'Name',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.name)
      },
      {
        header: 'Labels',
        value: (obj: KubeObject) => {
          const metadata = obj.metadata as KubeObject | undefined;
          const labels = metadata?.labels as Record<string, unknown> | undefined;
          const count = labels ? Object.keys(labels).length : 0;
          return count === 0 ? '—' : `${count} Label${count === 1 ? '' : 's'}`;
        }
      },
      {
        header: 'Age',
        type: 'age',
        value: (obj: KubeObject) =>
          ((obj.metadata as KubeObject | undefined)?.creationTimestamp as string) ?? null
      },
      {
        header: 'Status',
        type: 'status',
        value: (obj: KubeObject) =>
          safeString((obj.status as KubeObject | undefined)?.phase, 'Active')
      }
    ]
  },

  // 11. Event
  {
    group: '',
    resource: 'events',
    columns: [
      {
        header: 'Type',
        type: 'status',
        value: (obj: KubeObject) => safeString(obj.type, 'Normal')
      },
      {
        header: 'Message',
        value: (obj: KubeObject) => safeString(obj.message, '')
      },
      {
        header: 'Namespace',
        value: (obj: KubeObject) => safeString((obj.metadata as KubeObject | undefined)?.namespace)
      },
      {
        header: 'Involved Object',
        value: (obj: KubeObject) => {
          const inv = obj.involvedObject as KubeObject | undefined;
          const kind = safeString(inv?.kind, '-');
          const name = safeString(inv?.name, '-');
          return `${kind}: ${name}`;
        },
        link: (obj: KubeObject) => {
          const inv = obj.involvedObject as KubeObject | undefined;
          if (typeof inv?.kind !== 'string' || typeof inv?.name !== 'string') return null;
          const namespace =
            typeof inv.namespace === 'string' && inv.namespace
              ? inv.namespace
              : ((obj.metadata as KubeObject | undefined)?.namespace as string | undefined);
          return {
            kind: inv.kind,
            name: inv.name,
            ...(namespace ? { namespace } : {}),
            ...(typeof inv.apiVersion === 'string' ? { apiVersion: inv.apiVersion } : {})
          };
        }
      },
      {
        header: 'Source',
        value: (obj: KubeObject) => {
          const src = obj.source as KubeObject | undefined;
          return safeString(src?.component, '-');
        }
      },
      {
        header: 'Count',
        type: 'number',
        value: (obj: KubeObject) => (typeof obj.count === 'number' ? obj.count : 1)
      },
      {
        header: 'Age',
        type: 'age',
        value: (obj: KubeObject) =>
          ((obj.metadata as KubeObject | undefined)?.creationTimestamp as string) ?? null
      },
      {
        header: 'Last Seen',
        type: 'age',
        value: (obj: KubeObject) =>
          (obj.lastTimestamp as string) ??
          ((obj.metadata as KubeObject | undefined)?.creationTimestamp as string) ??
          null
      }
    ]
  }
];
