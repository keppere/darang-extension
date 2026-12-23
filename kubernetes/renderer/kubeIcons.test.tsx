// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import {
  Activity,
  ArrowDownUp,
  Blocks,
  Box,
  Boxes,
  Cable,
  Database,
  FilePlus,
  FileText,
  Gauge,
  GitCompare,
  Globe,
  Layers,
  ListTree,
  Network,
  Package,
  Puzzle,
  Server,
  Settings,
  ShieldCheck,
  SquareTerminal,
  type LucideIcon
} from 'lucide-react';
import {
  BUILTIN_KIND_ICONS,
  isBuiltInGroup,
  KNOWN_CRD_ICONS,
  KubeKindIcon,
  kubeKindIcon
} from './kubeIcons';
import { TREE_LABELS } from './kubeTree';

describe('kubeIcons', () => {
  const RESERVED_ICONS = new Set<LucideIcon>([
    Gauge,
    Layers,
    ListTree,
    FileText,
    SquareTerminal,
    Package,
    Network,
    Cable,
    FilePlus,
    GitCompare,
    ArrowDownUp,
    Activity,
    Boxes,
    Settings,
    Globe,
    Database,
    ShieldCheck,
    Blocks,
    Server
  ]);

  // All 60 rows from the final icon table (53 built-in/metrics + 7 CRDs)
  const ALL_MAPPED_KINDS: Array<{ group?: string; kind: string }> = [
    // Top / Cluster
    { group: '', kind: 'Node' },
    { group: '', kind: 'Namespace' },
    { group: '', kind: 'Event' },
    { group: 'events.k8s.io', kind: 'Event' },

    // Workloads
    { group: '', kind: 'Pod' },
    { group: 'apps', kind: 'Deployment' },
    { group: 'apps', kind: 'DaemonSet' },
    { group: 'apps', kind: 'StatefulSet' },
    { group: 'apps', kind: 'ReplicaSet' },
    { group: 'batch', kind: 'Job' },
    { group: 'batch', kind: 'CronJob' },
    { group: '', kind: 'ReplicationController' },
    { group: 'apps', kind: 'ControllerRevision' },
    { group: '', kind: 'PodTemplate' },

    // Config
    { group: '', kind: 'ConfigMap' },
    { group: '', kind: 'Secret' },
    { group: '', kind: 'ResourceQuota' },
    { group: '', kind: 'LimitRange' },
    { group: 'autoscaling', kind: 'HorizontalPodAutoscaler' },
    { group: 'policy', kind: 'PodDisruptionBudget' },
    { group: 'scheduling.k8s.io', kind: 'PriorityClass' },
    { group: 'node.k8s.io', kind: 'RuntimeClass' },
    { group: 'coordination.k8s.io', kind: 'Lease' },
    { group: 'admissionregistration.k8s.io', kind: 'MutatingWebhookConfiguration' },
    { group: 'admissionregistration.k8s.io', kind: 'ValidatingWebhookConfiguration' },
    { group: 'admissionregistration.k8s.io', kind: 'ValidatingAdmissionPolicy' },
    { group: 'admissionregistration.k8s.io', kind: 'ValidatingAdmissionPolicyBinding' },

    // Network
    { group: '', kind: 'Service' },
    { group: 'discovery.k8s.io', kind: 'EndpointSlice' },
    { group: '', kind: 'Endpoints' },
    { group: 'networking.k8s.io', kind: 'Ingress' },
    { group: 'networking.k8s.io', kind: 'IngressClass' },
    { group: 'networking.k8s.io', kind: 'NetworkPolicy' },

    // Storage
    { group: '', kind: 'PersistentVolume' },
    { group: '', kind: 'PersistentVolumeClaim' },
    { group: 'storage.k8s.io', kind: 'StorageClass' },
    { group: 'storage.k8s.io', kind: 'VolumeAttachment' },
    { group: 'storage.k8s.io', kind: 'CSIDriver' },
    { group: 'storage.k8s.io', kind: 'CSINode' },
    { group: 'storage.k8s.io', kind: 'CSIStorageCapacity' },
    { group: 'storage.k8s.io', kind: 'VolumeAttributesClass' },

    // Access Control
    { group: '', kind: 'ServiceAccount' },
    { group: 'rbac.authorization.k8s.io', kind: 'Role' },
    { group: 'rbac.authorization.k8s.io', kind: 'ClusterRole' },
    { group: 'rbac.authorization.k8s.io', kind: 'RoleBinding' },
    { group: 'rbac.authorization.k8s.io', kind: 'ClusterRoleBinding' },
    { group: 'certificates.k8s.io', kind: 'CertificateSigningRequest' },

    // Custom Resources & Cluster
    { group: 'apiextensions.k8s.io', kind: 'CustomResourceDefinition' },
    { group: 'apiregistration.k8s.io', kind: 'APIService' },
    { group: '', kind: 'ComponentStatus' },
    { group: 'flowcontrol.apiserver.k8s.io', kind: 'FlowSchema' },
    { group: 'flowcontrol.apiserver.k8s.io', kind: 'PriorityLevelConfiguration' },

    // Metrics
    { group: 'metrics.k8s.io', kind: 'PodMetrics' },
    { group: 'metrics.k8s.io', kind: 'NodeMetrics' },

    // Known CRD families
    { group: 'cert-manager.io', kind: 'Certificate' },
    { group: 'cert-manager.io', kind: 'Issuer' },
    { group: 'cert-manager.io', kind: 'ClusterIssuer' },
    { group: 'argoproj.io', kind: 'Application' },
    { group: 'kustomize.toolkit.fluxcd.io', kind: 'Kustomization' },
    { group: 'helm.toolkit.fluxcd.io', kind: 'HelmRelease' },
    { group: 'source.toolkit.fluxcd.io', kind: 'GitRepository' }
  ];

  it('maps every kind from TREE_LABELS to an icon', () => {
    // Map of group/resource from TREE_LABELS to kind name
    const RESOURCE_TO_KIND: Record<string, string> = {
      'core/nodes': 'Node',
      'core/namespaces': 'Namespace',
      'core/events': 'Event',
      'core/pods': 'Pod',
      'apps/deployments': 'Deployment',
      'apps/daemonsets': 'DaemonSet',
      'apps/statefulsets': 'StatefulSet',
      'apps/replicasets': 'ReplicaSet',
      'batch/jobs': 'Job',
      'batch/cronjobs': 'CronJob',
      'core/replicationcontrollers': 'ReplicationController',
      'apps/controllerrevisions': 'ControllerRevision',
      'core/podtemplates': 'PodTemplate',
      'core/configmaps': 'ConfigMap',
      'core/secrets': 'Secret',
      'core/resourcequotas': 'ResourceQuota',
      'core/limitranges': 'LimitRange',
      'autoscaling/horizontalpodautoscalers': 'HorizontalPodAutoscaler',
      'policy/poddisruptionbudgets': 'PodDisruptionBudget',
      'scheduling.k8s.io/priorityclasses': 'PriorityClass',
      'node.k8s.io/runtimeclasses': 'RuntimeClass',
      'coordination.k8s.io/leases': 'Lease',
      'admissionregistration.k8s.io/mutatingwebhookconfigurations': 'MutatingWebhookConfiguration',
      'admissionregistration.k8s.io/validatingwebhookconfigurations':
        'ValidatingWebhookConfiguration',
      'core/services': 'Service',
      'discovery.k8s.io/endpointslices': 'EndpointSlice',
      'core/endpoints': 'Endpoints',
      'networking.k8s.io/ingresses': 'Ingress',
      'networking.k8s.io/ingressclasses': 'IngressClass',
      'networking.k8s.io/networkpolicies': 'NetworkPolicy',
      'core/persistentvolumeclaims': 'PersistentVolumeClaim',
      'core/persistentvolumes': 'PersistentVolume',
      'storage.k8s.io/storageclasses': 'StorageClass',
      'core/serviceaccounts': 'ServiceAccount',
      'rbac.authorization.k8s.io/clusterroles': 'ClusterRole',
      'rbac.authorization.k8s.io/roles': 'Role',
      'rbac.authorization.k8s.io/clusterrolebindings': 'ClusterRoleBinding',
      'rbac.authorization.k8s.io/rolebindings': 'RoleBinding',
      'apiextensions.k8s.io/customresourcedefinitions': 'CustomResourceDefinition'
    };

    for (const [key] of Object.entries(TREE_LABELS)) {
      const [groupPart] = key.split('/');
      const group = groupPart === 'core' ? '' : groupPart;
      const kind = RESOURCE_TO_KIND[key];
      expect(kind, `Unknown resource key ${key}`).toBeDefined();

      const icon = kubeKindIcon({ group, kind });
      expect(icon).toBeDefined();
      expect(icon).not.toBe(Box);
      expect(icon).not.toBe(Puzzle);
      expect(RESERVED_ICONS.has(icon), `Kind ${kind} uses reserved icon`).toBe(false);
    }
  });

  it('guarantees uniqueness across all 60 mapped kind rows (only Event in core / events.k8s.io share Bell)', () => {
    const iconToKinds = new Map<LucideIcon, string[]>();

    for (const item of ALL_MAPPED_KINDS) {
      const icon = kubeKindIcon(item);
      expect(icon).toBeDefined();
      expect(icon).not.toBe(Box);
      expect(icon).not.toBe(Puzzle);
      expect(RESERVED_ICONS.has(icon), `Kind ${item.kind} uses reserved icon`).toBe(false);

      const label = item.group ? `${item.group}/${item.kind}` : item.kind;
      const existing = iconToKinds.get(icon) ?? [];
      existing.push(label);
      iconToKinds.set(icon, existing);
    }

    // Exactly 60 rows tested
    expect(ALL_MAPPED_KINDS.length).toBe(61); // 53 built-in + 1 extra Event (events.k8s.io) + 7 CRDs = 61 entries

    for (const [_icon, kinds] of iconToKinds.entries()) {
      if (kinds.length > 1) {
        // Only Event in core and events.k8s.io may share an icon
        expect(kinds).toEqual(['Event', 'events.k8s.io/Event']);
      }
    }
  });

  describe('isBuiltInGroup', () => {
    it('recognizes standard built-in groups', () => {
      expect(isBuiltInGroup('')).toBe(true);
      expect(isBuiltInGroup(undefined)).toBe(true);
      expect(isBuiltInGroup('core')).toBe(true);
      expect(isBuiltInGroup('apps')).toBe(true);
      expect(isBuiltInGroup('batch')).toBe(true);
      expect(isBuiltInGroup('autoscaling')).toBe(true);
      expect(isBuiltInGroup('policy')).toBe(true);
      expect(isBuiltInGroup('storage.k8s.io')).toBe(true);
      expect(isBuiltInGroup('rbac.authorization.k8s.io')).toBe(true);
      expect(isBuiltInGroup('admissionregistration.k8s.io')).toBe(true);
      expect(isBuiltInGroup('k8s.io')).toBe(true);
    });

    it('rejects foreign or CRD groups', () => {
      expect(isBuiltInGroup('cert-manager.io')).toBe(false);
      expect(isBuiltInGroup('argoproj.io')).toBe(false);
      expect(isBuiltInGroup('example.com')).toBe(false);
      expect(isBuiltInGroup('custom.org')).toBe(false);
    });
  });

  describe('kubeKindIcon lookup', () => {
    it('returns known CRD family icons by group and kind', () => {
      expect(kubeKindIcon({ group: 'cert-manager.io', kind: 'Certificate' })).toBe(
        KNOWN_CRD_ICONS['cert-manager.io/Certificate']
      );
      expect(kubeKindIcon({ group: 'argoproj.io', kind: 'Application' })).toBe(
        KNOWN_CRD_ICONS['argoproj.io/Application']
      );
      expect(kubeKindIcon({ group: 'kustomize.toolkit.fluxcd.io', kind: 'Kustomization' })).toBe(
        KNOWN_CRD_ICONS['kustomize.toolkit.fluxcd.io/Kustomization']
      );
      expect(kubeKindIcon({ group: 'helm.toolkit.fluxcd.io', kind: 'HelmRelease' })).toBe(
        KNOWN_CRD_ICONS['helm.toolkit.fluxcd.io/HelmRelease']
      );
      expect(kubeKindIcon({ group: 'source.toolkit.fluxcd.io', kind: 'GitRepository' })).toBe(
        KNOWN_CRD_ICONS['source.toolkit.fluxcd.io/GitRepository']
      );
    });

    it('falls back to Puzzle for CRD sharing a built-in kind name under a foreign group', () => {
      // A CRD named Service in example.com must get Puzzle, not Waypoints
      expect(kubeKindIcon({ group: 'example.com', kind: 'Service' })).toBe(Puzzle);
      expect(kubeKindIcon({ group: 'example.com', kind: 'Pod' })).toBe(Puzzle);
      expect(kubeKindIcon({ group: 'example.com', kind: 'Deployment' })).toBe(Puzzle);
    });

    it('falls back to Puzzle for unknown kinds or undefined', () => {
      expect(kubeKindIcon({ group: 'example.com', kind: 'CustomThing' })).toBe(Puzzle);
      expect(kubeKindIcon('UnknownKind')).toBe(Puzzle);
      expect(kubeKindIcon(undefined)).toBe(Puzzle);
      expect(kubeKindIcon('')).toBe(Puzzle);
    });

    it('resolves built-in kinds when called with plain kind string for backward compatibility', () => {
      expect(kubeKindIcon('Pod')).toBe(BUILTIN_KIND_ICONS.Pod);
      expect(kubeKindIcon('Deployment')).toBe(BUILTIN_KIND_ICONS.Deployment);
      expect(kubeKindIcon('Service')).toBe(BUILTIN_KIND_ICONS.Service);
      expect(kubeKindIcon('ConfigMap')).toBe(BUILTIN_KIND_ICONS.ConfigMap);
      expect(kubeKindIcon('Secret')).toBe(BUILTIN_KIND_ICONS.Secret);
    });
  });

  describe('KubeKindIcon component', () => {
    it('renders the Puzzle SVG for a CRD with an unknown group', () => {
      const { container } = render(<KubeKindIcon kind="Widget" group="example.com" />);
      const svg = container.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg?.classList.contains('lucide-puzzle')).toBe(true);
    });

    it('renders the correct kind SVG for built-in resources', () => {
      const { container } = render(<KubeKindIcon kind="Pod" group="" />);
      const svg = container.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg?.classList.contains('lucide-container')).toBe(true);
    });

    it('renders the correct kind SVG for known CRDs', () => {
      const { container } = render(<KubeKindIcon kind="Certificate" group="cert-manager.io" />);
      const svg = container.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg?.classList.contains('lucide-file-badge')).toBe(true);
    });

    it('renders backward-compatibly when group is omitted', () => {
      const { container } = render(<KubeKindIcon kind="Service" />);
      const svg = container.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg?.classList.contains('lucide-waypoints')).toBe(true);
    });
  });
});
