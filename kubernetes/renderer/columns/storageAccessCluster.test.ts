import { describe, expect, it } from 'vitest';
import { columnsFor } from './index';
import type { ColumnContext, KubeObject } from './types';

describe('Storage, access control and cluster columns', () => {
  const ctx: ColumnContext = { now: new Date('2026-10-31T12:00:00Z').getTime() };

  describe('PersistentVolumeClaim', () => {
    const cols = columnsFor('', 'persistentvolumeclaims');
    it('registers expected columns in exact order', () => {
      expect(cols).toBeDefined();
      expect(cols!.map(c => c.header)).toEqual([
        'Name',
        'Namespace',
        'Storage class',
        'Size',
        'Pods',
        'Age',
        'Status'
      ]);
    });

    it('extracts values from a standard PVC object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'data-pvc',
          namespace: 'default',
          creationTimestamp: '2026-10-30T12:00:00Z'
        },
        spec: {
          storageClassName: 'standard',
          resources: { requests: { storage: '10Gi' } }
        },
        status: {
          phase: 'Bound',
          capacity: { storage: '10Gi' }
        }
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual([
        'data-pvc',
        'default',
        'standard',
        '10Gi',
        '—',
        '2026-10-30T12:00:00Z',
        'Bound'
      ]);
    });

    it('handles missing fields gracefully without throwing', () => {
      const obj: KubeObject = {};
      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual(['', '', '—', '—', '—', null, 'Unknown']);
    });
  });

  describe('PersistentVolume', () => {
    const cols = columnsFor('', 'persistentvolumes');
    it('registers expected columns in exact order', () => {
      expect(cols).toBeDefined();
      expect(cols!.map(c => c.header)).toEqual([
        'Name',
        'Storage Class',
        'Capacity',
        'Claim',
        'Age',
        'Status'
      ]);
    });

    it('extracts values from a standard PV object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'pv-volume-1',
          creationTimestamp: '2026-10-29T12:00:00Z'
        },
        spec: {
          storageClassName: 'fast-ssd',
          capacity: { storage: '50Gi' },
          claimRef: {
            kind: 'PersistentVolumeClaim',
            name: 'data-pvc',
            namespace: 'default'
          }
        },
        status: {
          phase: 'Bound'
        }
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual([
        'pv-volume-1',
        'fast-ssd',
        '50Gi',
        'data-pvc',
        '2026-10-29T12:00:00Z',
        'Bound'
      ]);
    });

    it('handles missing fields gracefully', () => {
      const obj: KubeObject = {};
      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual(['', '—', '—', '—', null, 'Unknown']);
    });
  });

  describe('StorageClass', () => {
    const cols = columnsFor('storage.k8s.io', 'storageclasses');
    it('registers expected columns in exact order', () => {
      expect(cols).toBeDefined();
      expect(cols!.map(c => c.header)).toEqual([
        'Name',
        'Provisioner',
        'Reclaim Policy',
        'Default',
        'Age'
      ]);
    });

    it('extracts values from a default StorageClass', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'standard',
          creationTimestamp: '2026-10-20T12:00:00Z',
          annotations: {
            'storageclass.kubernetes.io/is-default-class': 'true'
          }
        },
        provisioner: 'kubernetes.io/no-provisioner',
        reclaimPolicy: 'Delete'
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual([
        'standard',
        'kubernetes.io/no-provisioner',
        'Delete',
        'Yes',
        '2026-10-20T12:00:00Z'
      ]);
    });

    it('extracts values from a non-default StorageClass with missing fields', () => {
      const obj: KubeObject = {
        metadata: { name: 'custom' }
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual(['custom', '—', 'Delete', '', null]);
    });
  });

  describe('ServiceAccount', () => {
    const cols = columnsFor('', 'serviceaccounts');
    it('registers expected columns in exact order', () => {
      expect(cols).toBeDefined();
      expect(cols!.map(c => c.header)).toEqual(['Name', 'Namespace', 'Secrets', 'Age']);
      expect(cols!.find(c => c.header === 'Secrets')?.type).toBe('number');
    });

    it('extracts values from a ServiceAccount', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'builder-sa',
          namespace: 'kube-system',
          creationTimestamp: '2026-10-25T12:00:00Z'
        },
        secrets: [{ name: 'token-1' }, { name: 'token-2' }]
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual(['builder-sa', 'kube-system', 2, '2026-10-25T12:00:00Z']);
    });

    it('handles empty/missing secrets', () => {
      const obj: KubeObject = {
        metadata: { name: 'default', namespace: 'default' }
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual(['default', 'default', 0, null]);
    });
  });

  describe('Role', () => {
    const cols = columnsFor('rbac.authorization.k8s.io', 'roles');
    it('registers expected columns in exact order', () => {
      expect(cols).toBeDefined();
      expect(cols!.map(c => c.header)).toEqual(['Name', 'Namespace', 'Age']);
    });

    it('extracts values from a Role', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'pod-reader',
          namespace: 'dev',
          creationTimestamp: '2026-10-28T08:00:00Z'
        }
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual(['pod-reader', 'dev', '2026-10-28T08:00:00Z']);
    });
  });

  describe('RoleBinding', () => {
    const cols = columnsFor('rbac.authorization.k8s.io', 'rolebindings');
    it('registers expected columns in exact order', () => {
      expect(cols).toBeDefined();
      expect(cols!.map(c => c.header)).toEqual(['Name', 'Namespace', 'Bindings', 'Age']);
    });

    it('extracts values with multiple subjects', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'read-pods-binding',
          namespace: 'dev',
          creationTimestamp: '2026-10-28T08:30:00Z'
        },
        subjects: [
          { kind: 'User', name: 'alice' },
          { kind: 'ServiceAccount', name: 'bot-sa' }
        ]
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual(['read-pods-binding', 'dev', 'alice, bot-sa', '2026-10-28T08:30:00Z']);
    });

    it('handles empty subjects list', () => {
      const obj: KubeObject = {
        metadata: { name: 'empty-binding', namespace: 'dev' }
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual(['empty-binding', 'dev', '—', null]);
    });
  });

  describe('ClusterRole', () => {
    const cols = columnsFor('rbac.authorization.k8s.io', 'clusterroles');
    it('registers expected columns in exact order', () => {
      expect(cols).toBeDefined();
      expect(cols!.map(c => c.header)).toEqual(['Name', 'Age']);
    });

    it('extracts values from a ClusterRole', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'cluster-admin',
          creationTimestamp: '2026-10-01T00:00:00Z'
        }
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual(['cluster-admin', '2026-10-01T00:00:00Z']);
    });
  });

  describe('ClusterRoleBinding', () => {
    const cols = columnsFor('rbac.authorization.k8s.io', 'clusterrolebindings');
    it('registers expected columns in exact order', () => {
      expect(cols).toBeDefined();
      expect(cols!.map(c => c.header)).toEqual(['Name', 'Bindings', 'Age']);
    });

    it('extracts values from ClusterRoleBinding', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'admin-binding',
          creationTimestamp: '2026-10-01T00:00:00Z'
        },
        subjects: [{ kind: 'Group', name: 'system:masters' }]
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual(['admin-binding', 'system:masters', '2026-10-01T00:00:00Z']);
    });
  });

  describe('Node', () => {
    const cols = columnsFor('', 'nodes');
    it('registers expected columns in exact order with cpu/memory/number types', () => {
      expect(cols).toBeDefined();
      expect(cols!.map(c => c.header)).toEqual([
        'Name',
        'CPU',
        'Memory',
        'Disk',
        'Taints',
        'Roles',
        'Version',
        'Age',
        'Conditions'
      ]);
      expect(cols!.find(c => c.header === 'CPU')?.type).toBe('cpu');
      expect(cols!.find(c => c.header === 'Memory')?.type).toBe('memory');
      expect(cols!.find(c => c.header === 'Taints')?.type).toBe('number');
    });

    it('extracts values from a complete Node object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'node-control-plane-1',
          creationTimestamp: '2026-10-15T00:00:00Z',
          labels: {
            'node-role.kubernetes.io/control-plane': '',
            'node-role.kubernetes.io/master': ''
          }
        },
        spec: {
          taints: [{ key: 'node-role.kubernetes.io/control-plane', effect: 'NoSchedule' }]
        },
        status: {
          nodeInfo: {
            kubeletVersion: 'v1.30.2'
          },
          capacity: {
            cpu: '4',
            memory: '16384Mi',
            'ephemeral-storage': '104857600Ki'
          },
          conditions: [
            { type: 'MemoryPressure', status: 'False' },
            { type: 'Ready', status: 'True' }
          ]
        }
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual([
        'node-control-plane-1',
        null, // CPU (handled by metrics join)
        null, // Memory (handled by metrics join)
        '100 GiB',
        1,
        'control-plane, master',
        'v1.30.2',
        '2026-10-15T00:00:00Z',
        'Ready'
      ]);
    });

    it('handles NotReady condition with message', () => {
      const obj: KubeObject = {
        metadata: { name: 'failing-node' },
        status: {
          conditions: [
            { type: 'Ready', status: 'False', message: 'Kubelet stopped posting node status' }
          ]
        }
      };

      const condCol = cols!.find(c => c.header === 'Conditions');
      expect(condCol?.value(obj, ctx)).toBe('Kubelet stopped posting node status');
    });
  });

  describe('Namespace', () => {
    const cols = columnsFor('', 'namespaces');
    it('registers expected columns in exact order', () => {
      expect(cols).toBeDefined();
      expect(cols!.map(c => c.header)).toEqual(['Name', 'Labels', 'Age', 'Status']);
    });

    it('extracts values from a Namespace', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'production',
          creationTimestamp: '2026-09-01T00:00:00Z',
          labels: {
            env: 'prod',
            tier: 'frontend'
          }
        },
        status: {
          phase: 'Active'
        }
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual(['production', '2 Labels', '2026-09-01T00:00:00Z', 'Active']);
    });

    it('handles 1 label and 0 labels singular/plural', () => {
      const oneLabel: KubeObject = {
        metadata: { name: 'test', labels: { env: 'test' } }
      };
      const noLabels: KubeObject = {
        metadata: { name: 'empty' }
      };

      const labelsCol = cols!.find(c => c.header === 'Labels')!;
      expect(labelsCol.value(oneLabel, ctx)).toBe('1 Label');
      expect(labelsCol.value(noLabels, ctx)).toBe('—');
    });
  });

  describe('Event', () => {
    const cols = columnsFor('', 'events');
    it('registers expected columns in exact order', () => {
      expect(cols).toBeDefined();
      expect(cols!.map(c => c.header)).toEqual([
        'Type',
        'Message',
        'Namespace',
        'Involved Object',
        'Source',
        'Count',
        'Age',
        'Last Seen'
      ]);
      expect(cols!.find(c => c.header === 'Count')?.type).toBe('number');
      expect(cols!.find(c => c.header === 'Last Seen')?.type).toBe('age');
    });

    it('extracts values from an Event', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'web-pod.17b4c8a912',
          namespace: 'default',
          creationTimestamp: '2026-10-31T11:00:00Z'
        },
        type: 'Warning',
        message: 'Failed to pull image "nginx:invalid"',
        reason: 'Failed',
        source: { component: 'kubelet', host: 'node-1' },
        involvedObject: {
          kind: 'Pod',
          name: 'web-pod',
          namespace: 'default'
        },
        count: 5,
        lastTimestamp: '2026-10-31T11:55:00Z'
      };

      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual([
        'Warning',
        'Failed to pull image "nginx:invalid"',
        'default',
        'Pod: web-pod',
        'kubelet',
        5,
        '2026-10-31T11:00:00Z',
        '2026-10-31T11:55:00Z'
      ]);
    });

    it('falls back when event fields are missing', () => {
      const obj: KubeObject = {};
      const values = cols!.map(c => c.value(obj, ctx));
      expect(values).toEqual(['Normal', '', '', '-: -', '-', 1, null, null]);
    });
  });
});
