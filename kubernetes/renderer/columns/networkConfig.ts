import type { KubeKindColumns } from './types';
import {
  formatEndpointsStr,
  formatEndpointSliceEndpoints,
  formatEndpointSlicePorts,
  formatHpaMetrics,
  formatHpaStatusText,
  formatIngressLoadBalancers,
  formatIngressRules,
  formatServiceExternalIps,
  formatServicePorts,
  str
} from './networkConfig.helpers';
import { isRecord } from '@shared/utils/guards';

/** Network, config and policy kinds (Services … webhooks, ConfigMaps, Secrets, quotas, HPAs, PDBs, classes, leases). */
export const NETWORK_CONFIG_COLUMNS: KubeKindColumns[] = [
  // 1. Service
  {
    group: '',
    resource: 'services',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.namespace) ?? '') : '')
      },
      {
        header: 'Type',
        value: obj => (isRecord(obj.spec) ? (str(obj.spec.type) ?? 'ClusterIP') : 'ClusterIP')
      },
      {
        header: 'Cluster IP',
        value: obj => (isRecord(obj.spec) ? str(obj.spec.clusterIP) || '—' : '—')
      },
      {
        header: 'Ports',
        value: obj => formatServicePorts(obj.spec)
      },
      {
        header: 'External IP',
        value: obj => formatServiceExternalIps(obj.spec, obj.status)
      },
      {
        header: 'Selector',
        value: obj => {
          if (!isRecord(obj.spec) || !isRecord(obj.spec.selector)) return '—';
          const entries = Object.entries(obj.spec.selector);
          if (entries.length === 0) return '—';
          return entries.map(([k, v]) => `${k}=${String(v)}`).join(', ');
        }
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      },
      {
        header: 'Status',
        type: 'status',
        value: () => 'Active'
      }
    ]
  },

  // 2. Endpoints
  {
    group: '',
    resource: 'endpoints',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.namespace) ?? '') : '')
      },
      {
        header: 'Endpoints',
        value: obj => formatEndpointsStr(obj.subsets)
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 3. EndpointSlice
  {
    group: 'discovery.k8s.io',
    resource: 'endpointslices',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.namespace) ?? '') : '')
      },
      {
        header: 'Address Type',
        value: obj => str(obj.addressType) ?? 'IPv4'
      },
      {
        header: 'Endpoints',
        value: obj => formatEndpointSliceEndpoints(obj.endpoints, obj.ports)
      },
      {
        header: 'Ports',
        value: obj => formatEndpointSlicePorts(obj.ports)
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 4. Ingress
  {
    group: 'networking.k8s.io',
    resource: 'ingresses',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.namespace) ?? '') : '')
      },
      {
        header: 'LoadBalancers',
        value: obj => formatIngressLoadBalancers(obj.status)
      },
      {
        header: 'Rules',
        value: obj => formatIngressRules(obj.spec)
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 5. IngressClass
  {
    group: 'networking.k8s.io',
    resource: 'ingressclasses',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? str(obj.metadata.namespace) || '—' : '—')
      },
      {
        header: 'Controller',
        value: obj => (isRecord(obj.spec) ? str(obj.spec.controller) || '—' : '—')
      },
      {
        header: 'API Group',
        value: obj => {
          const p =
            isRecord(obj.spec) && isRecord(obj.spec.parameters) ? obj.spec.parameters : undefined;
          return (p && str(p.apiGroup)) || '—';
        }
      },
      {
        header: 'Scope',
        value: obj => {
          const p =
            isRecord(obj.spec) && isRecord(obj.spec.parameters) ? obj.spec.parameters : undefined;
          return (p && str(p.scope)) || '—';
        }
      },
      {
        header: 'Kind',
        value: obj => {
          const p =
            isRecord(obj.spec) && isRecord(obj.spec.parameters) ? obj.spec.parameters : undefined;
          return (p && str(p.kind)) || '—';
        }
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 6. NetworkPolicy
  {
    group: 'networking.k8s.io',
    resource: 'networkpolicies',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.namespace) ?? '') : '')
      },
      {
        header: 'Policy Types',
        value: obj => {
          if (
            !isRecord(obj.spec) ||
            !Array.isArray(obj.spec.policyTypes) ||
            obj.spec.policyTypes.length === 0
          ) {
            return 'Ingress';
          }
          return obj.spec.policyTypes.filter((t): t is string => typeof t === 'string').join(', ');
        }
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 7. ConfigMap
  {
    group: '',
    resource: 'configmaps',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.namespace) ?? '') : '')
      },
      {
        header: 'Keys',
        value: obj => {
          const keys = isRecord(obj.data) ? Object.keys(obj.data) : [];
          return keys.length > 0 ? keys.join(', ') : '—';
        }
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 8. Secret
  {
    group: '',
    resource: 'secrets',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.namespace) ?? '') : '')
      },
      {
        header: 'Labels',
        value: obj => {
          const labels =
            isRecord(obj.metadata) && isRecord(obj.metadata.labels) ? obj.metadata.labels : {};
          const entries = Object.entries(labels);
          return entries.length > 0 ? entries.map(([k, v]) => `${k}=${String(v)}`).join(', ') : '—';
        }
      },
      {
        header: 'Keys',
        value: obj => {
          const dataKeys = isRecord(obj.data) ? Object.keys(obj.data) : [];
          const stringDataKeys = isRecord(obj.stringData) ? Object.keys(obj.stringData) : [];
          const keys = Array.from(new Set([...dataKeys, ...stringDataKeys]));
          return keys.length > 0 ? keys.join(', ') : '—';
        }
      },
      {
        header: 'Type',
        value: obj => str(obj.type) ?? 'Opaque'
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 9. ResourceQuota
  {
    group: '',
    resource: 'resourcequotas',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.namespace) ?? '') : '')
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 10. LimitRange
  {
    group: '',
    resource: 'limitranges',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.namespace) ?? '') : '')
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 11. HorizontalPodAutoscaler
  {
    group: 'autoscaling',
    resource: 'horizontalpodautoscalers',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.namespace) ?? '') : '')
      },
      {
        header: 'Metrics',
        value: obj => {
          const metricsList = formatHpaMetrics(obj.spec, obj.status);
          return metricsList.map(m => `${m.current} / ${m.target}`).join(', ') || '—';
        }
      },
      {
        header: 'Min Pods',
        type: 'number',
        value: obj =>
          isRecord(obj.spec) && typeof obj.spec.minReplicas === 'number' ? obj.spec.minReplicas : 1
      },
      {
        header: 'Max Pods',
        type: 'number',
        value: obj =>
          isRecord(obj.spec) && typeof obj.spec.maxReplicas === 'number' ? obj.spec.maxReplicas : 1
      },
      {
        header: 'Replicas',
        type: 'number',
        value: obj =>
          isRecord(obj.status) && typeof obj.status.currentReplicas === 'number'
            ? obj.status.currentReplicas
            : 0
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      },
      {
        header: 'Status',
        type: 'status',
        value: obj => formatHpaStatusText(obj.status)
      }
    ]
  },

  // 12. PodDisruptionBudget
  {
    group: 'policy',
    resource: 'poddisruptionbudgets',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.namespace) ?? '') : '')
      },
      {
        header: 'Min Available',
        value: obj =>
          isRecord(obj.spec) && obj.spec.minAvailable !== undefined
            ? String(obj.spec.minAvailable)
            : 'N/A'
      },
      {
        header: 'Max Unavailable',
        value: obj =>
          isRecord(obj.spec) && obj.spec.maxUnavailable !== undefined
            ? String(obj.spec.maxUnavailable)
            : 'N/A'
      },
      {
        header: 'Current Healthy',
        type: 'number',
        value: obj =>
          isRecord(obj.status) && typeof obj.status.currentHealthy === 'number'
            ? obj.status.currentHealthy
            : 0
      },
      {
        header: 'Desired Healthy',
        type: 'number',
        value: obj =>
          isRecord(obj.status) && typeof obj.status.desiredHealthy === 'number'
            ? obj.status.desiredHealthy
            : 0
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 13. PriorityClass
  {
    group: 'scheduling.k8s.io',
    resource: 'priorityclasses',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Value',
        type: 'number',
        value: obj => (typeof obj.value === 'number' ? obj.value : 0)
      },
      {
        header: 'Global Default',
        value: obj => (obj.globalDefault ? 'true' : 'false')
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 14. RuntimeClass
  {
    group: 'node.k8s.io',
    resource: 'runtimeclasses',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Handler',
        value: obj => str(obj.handler) ?? ''
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 15. Lease
  {
    group: 'coordination.k8s.io',
    resource: 'leases',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Namespace',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.namespace) ?? '') : '')
      },
      {
        header: 'Holder',
        value: obj => (isRecord(obj.spec) ? str(obj.spec.holderIdentity) || '—' : '—')
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 16. MutatingWebhookConfiguration
  {
    group: 'admissionregistration.k8s.io',
    resource: 'mutatingwebhookconfigurations',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Webhooks',
        type: 'number',
        value: obj => (Array.isArray(obj.webhooks) ? obj.webhooks.length : 0)
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  },

  // 17. ValidatingWebhookConfiguration
  {
    group: 'admissionregistration.k8s.io',
    resource: 'validatingwebhookconfigurations',
    columns: [
      {
        header: 'Name',
        value: obj => (isRecord(obj.metadata) ? (str(obj.metadata.name) ?? '') : '')
      },
      {
        header: 'Webhooks',
        type: 'number',
        value: obj => (Array.isArray(obj.webhooks) ? obj.webhooks.length : 0)
      },
      {
        header: 'Age',
        type: 'age',
        value: obj =>
          isRecord(obj.metadata) ? (str(obj.metadata.creationTimestamp) ?? null) : null
      }
    ]
  }
];
