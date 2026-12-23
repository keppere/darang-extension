import { describe, expect, it } from 'vitest';
import type { KubeObject } from '../columns/types';
import { overviewFor } from './index';
import type { OverviewContext } from './types';
import { valueAtPath } from './editHelpers';

describe('Storage, access control and cluster overviews', () => {
  const now = new Date('2026-10-31T12:00:00Z').getTime();
  const ctx: OverviewContext = { now, zone: 'UTC' };

  describe('PersistentVolumeClaim', () => {
    const ov = overviewFor('', 'PersistentVolumeClaim');
    it('is registered', () => {
      expect(ov).toBeDefined();
    });

    it('summarizes a full PVC object with volume, selector, and bound tone', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'db-pvc',
          namespace: 'postgres',
          creationTimestamp: '2026-10-30T12:00:00Z',
          finalizers: ['kubernetes.io/pvc-protection']
        },
        spec: {
          volumeName: 'pv-storage-01',
          volumeMode: 'Filesystem',
          accessModes: ['ReadWriteOnce'],
          storageClassName: 'fast-ssd',
          resources: { requests: { storage: '20Gi' } },
          selector: {
            matchLabels: { app: 'postgres' },
            matchExpressions: [{ key: 'tier', operator: 'In', values: ['db'] }]
          }
        },
        status: {
          phase: 'Bound',
          capacity: { storage: '20Gi' }
        }
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(2);

      const propSection = sections[0];
      expect(propSection.title).toBeUndefined();
      expect(propSection.rows).toEqual([
        {
          label: 'Created',
          value: expect.stringMatching(/^1d ago \(/)
        },
        { label: 'Name', value: 'db-pvc', mono: true },
        {
          label: 'Namespace',
          value: 'postgres',
          link: { kind: 'Namespace', name: 'postgres' }
        },
        { label: 'Finalizers', value: '1 Finalizers' },
        {
          label: 'Access Modes',
          value: 'ReadWriteOnce',
          edit: {
            path: ['spec', 'accessModes'],
            control: { type: 'stringList' },
            lockedReason: 'cannot be changed after creation'
          }
        },
        {
          label: 'Storage Class Name',
          value: 'fast-ssd',
          mono: true,
          link: { kind: 'StorageClass', name: 'fast-ssd' },
          edit: {
            path: ['spec', 'storageClassName'],
            control: { type: 'string' },
            lockedReason: 'cannot be changed after creation'
          }
        },
        {
          label: 'Volume',
          value: 'pv-storage-01',
          mono: true,
          link: { kind: 'PersistentVolume', name: 'pv-storage-01' },
          edit: {
            path: ['spec', 'volumeName'],
            control: { type: 'string' },
            lockedReason: 'cannot be changed after creation'
          }
        },
        {
          label: 'Storage',
          value: '20Gi',
          edit: {
            path: ['spec', 'resources', 'requests', 'storage'],
            control: { type: 'quantity' }
          }
        },
        {
          label: 'Volume Mode',
          value: 'Filesystem',
          edit: {
            path: ['spec', 'volumeMode'],
            control: { type: 'enum', options: ['Filesystem', 'Block'] },
            lockedReason: 'cannot be changed after creation'
          }
        },
        { label: 'Pods', value: '—' },
        { label: 'Status', value: 'Bound', tone: 'ok' }
      ]);

      const selSection = sections[1];
      expect(selSection.title).toBe('Selector');
      expect(selSection.rows).toEqual([
        { label: 'Match Labels', value: '1 Labels' },
        { label: 'Match Expressions', value: '1 Expressions' }
      ]);
    });

    it('summarizes a PVC with distinct requested vs actual capacity and lost tone', () => {
      const obj: KubeObject = {
        metadata: { name: 'resized-pvc', namespace: 'default' },
        spec: {
          resources: { requests: { storage: '50Gi' } }
        },
        status: {
          phase: 'Lost',
          capacity: { storage: '20Gi' }
        }
      };

      const sections = ov!.summarize(obj, ctx);
      const labels = sections[0].rows.map(r => r.label);
      expect(labels).toContain('Requested Capacity');
      expect(labels).toContain('Capacity');

      const statusRow = sections[0].rows.find(r => r.label === 'Status');
      expect(statusRow).toEqual({ label: 'Status', value: 'Lost', tone: 'error' });
    });

    it('summarizes a minimal PVC without selector or finalizers', () => {
      const obj: KubeObject = {
        metadata: { name: 'raw-pvc', namespace: 'default' }
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(1);
      const labels = sections[0].rows.map(r => r.label);
      expect(labels).not.toContain('Finalizers');
      expect(labels).toContain('Created');
      expect(labels).toContain('Name');
      expect(labels).toContain('Namespace');
      expect(labels).toContain('Access Modes');
      expect(labels).toContain('Storage Class Name');
      expect(labels).toContain('Storage');
      expect(labels).toContain('Volume Mode');
      expect(labels).toContain('Pods');
      expect(labels).toContain('Status');
    });
  });

  describe('PersistentVolume', () => {
    const ov = overviewFor('', 'PersistentVolume');
    it('is registered', () => {
      expect(ov).toBeDefined();
    });

    it('summarizes PV with CSI provider, claimRef, and node affinity table', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'pvc-9a8b7c',
          creationTimestamp: '2026-10-25T12:00:00Z',
          finalizers: ['kubernetes.io/pv-protection']
        },
        spec: {
          capacity: { storage: '100Gi' },
          accessModes: ['ReadWriteMany'],
          persistentVolumeReclaimPolicy: 'Retain',
          storageClassName: 'nfs-client',
          volumeMode: 'Filesystem',
          mountOptions: ['hard', 'nfsvers=4.1'],
          csi: {
            driver: 'nfs.csi.k8s.io',
            volumeHandle: 'nfs-vol-handle-99',
            fsType: 'ext4',
            readOnly: false,
            volumeAttributes: {
              server: '10.0.0.5',
              share: '/exports'
            }
          },
          claimRef: {
            kind: 'PersistentVolumeClaim',
            name: 'media-pvc',
            namespace: 'media'
          },
          nodeAffinity: {
            required: {
              nodeSelectorTerms: [
                {
                  matchExpressions: [
                    {
                      key: 'topology.kubernetes.io/zone',
                      operator: 'In',
                      values: ['us-east-1a', 'us-east-1b']
                    }
                  ]
                }
              ]
            }
          }
        },
        status: {
          phase: 'Bound'
        }
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(4);

      // 0. Properties
      expect(sections[0].title).toBeUndefined();
      expect(sections[0].rows).toEqual([
        {
          label: 'Created',
          value: expect.stringMatching(/^6d ago \(/)
        },
        { label: 'Name', value: 'pvc-9a8b7c', mono: true },
        { label: 'Finalizers', value: '1 Finalizers' },
        {
          label: 'Capacity',
          value: '100Gi',
          edit: {
            path: ['spec', 'capacity', 'storage'],
            control: { type: 'quantity' }
          }
        },
        {
          label: 'Access Modes',
          value: 'ReadWriteMany',
          edit: {
            path: ['spec', 'accessModes'],
            control: { type: 'stringList' }
          }
        },
        {
          label: 'Reclaim Policy',
          value: 'Retain',
          edit: {
            path: ['spec', 'persistentVolumeReclaimPolicy'],
            control: { type: 'enum', options: ['Retain', 'Delete', 'Recycle'] }
          }
        },
        {
          label: 'Storage Class Name',
          value: 'nfs-client',
          mono: true,
          link: { kind: 'StorageClass', name: 'nfs-client' },
          edit: {
            clearable: true,
            path: ['spec', 'storageClassName'],
            control: { type: 'string' }
          }
        },
        { label: 'Status', value: 'Bound', tone: 'ok' },
        {
          label: 'Volume Mode',
          value: 'Filesystem',
          edit: {
            path: ['spec', 'volumeMode'],
            control: { type: 'enum', options: ['Filesystem', 'Block'] },
            lockedReason: 'cannot be changed after creation'
          }
        },
        {
          label: 'Mount Options',
          value: 'hard, nfsvers=4.1',
          edit: {
            clearable: true,
            path: ['spec', 'mountOptions'],
            control: { type: 'stringList' }
          }
        }
      ]);

      // 1. Provider
      expect(sections[1].title).toBe('Provider');
      expect(sections[1].rows).toEqual([
        {
          label: 'Source Provider',
          value: 'Container Storage Interface',
          edit: {
            path: ['spec', 'csi'],
            control: { type: 'string' },
            lockedReason: 'cannot be changed after creation'
          }
        },
        { label: 'Driver', value: 'nfs.csi.k8s.io', mono: true },
        { label: 'Volume Handle', value: 'nfs-vol-handle-99', mono: true },
        { label: 'server', value: '10.0.0.5' },
        { label: 'share', value: '/exports' },
        { label: 'FS Type', value: 'ext4' },
        { label: 'Read Only', value: 'false' }
      ]);

      // 2. Claim
      expect(sections[2].title).toBe('Claim');
      expect(sections[2].rows).toEqual([
        { label: 'Type', value: 'PersistentVolumeClaim' },
        {
          label: 'Name',
          value: 'media-pvc',
          mono: true,
          link: { kind: 'PersistentVolumeClaim', name: 'media-pvc', namespace: 'media' }
        },
        {
          label: 'Namespace',
          value: 'media',
          link: { kind: 'Namespace', name: 'media' }
        }
      ]);

      // 3. Node Affinity
      expect(sections[3].title).toBe('Node Affinity');
      expect(sections[3].table).toEqual({
        headers: ['Key', 'Operator', 'Values'],
        kinds: ['text', 'text', 'text'],
        lines: [['topology.kubernetes.io/zone', 'In', 'us-east-1a, us-east-1b']]
      });
    });

    it('summarizes PV with HostPath provider', () => {
      const obj: KubeObject = {
        metadata: { name: 'hostpath-pv' },
        spec: {
          hostPath: { path: '/mnt/data', type: 'Directory' }
        }
      };

      const sections = ov!.summarize(obj, ctx);
      const providerSec = sections.find(s => s.title === 'Provider');
      expect(providerSec).toBeDefined();
      expect(providerSec!.rows).toEqual([
        {
          label: 'Source Provider',
          value: 'HostPath',
          edit: {
            path: ['spec', 'hostPath'],
            control: { type: 'string' },
            lockedReason: 'cannot be changed after creation'
          }
        },
        { label: 'Path', value: '/mnt/data', mono: true },
        { label: 'Type', value: 'Directory' }
      ]);
    });

    it('summarizes PV with NFS provider', () => {
      const obj: KubeObject = {
        metadata: { name: 'nfs-pv' },
        spec: {
          nfs: { server: '10.10.10.10', path: '/share', readOnly: true }
        }
      };

      const sections = ov!.summarize(obj, ctx);
      const providerSec = sections.find(s => s.title === 'Provider');
      expect(providerSec).toBeDefined();
      expect(providerSec!.rows).toEqual([
        {
          label: 'Source Provider',
          value: 'NFS',
          edit: {
            path: ['spec', 'nfs'],
            control: { type: 'string' },
            lockedReason: 'cannot be changed after creation'
          }
        },
        { label: 'Server', value: '10.10.10.10', mono: true },
        { label: 'Path', value: '/share', mono: true },
        { label: 'Read Only', value: 'true' }
      ]);
    });
  });

  describe('StorageClass', () => {
    const ov = overviewFor('storage.k8s.io', 'StorageClass');
    it('is registered', () => {
      expect(ov).toBeDefined();
    });

    it('summarizes full StorageClass with parameters, allowed topologies, and default tone', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'gp3',
          creationTimestamp: '2026-10-10T00:00:00Z',
          annotations: {
            'storageclass.kubernetes.io/is-default-class': 'true'
          }
        },
        provisioner: 'ebs.csi.aws.com',
        volumeBindingMode: 'WaitForFirstConsumer',
        reclaimPolicy: 'Delete',
        allowVolumeExpansion: true,
        mountOptions: ['debug'],
        parameters: {
          type: 'gp3',
          iops: '3000'
        },
        allowedTopologies: [
          {
            matchLabelExpressions: [
              {
                key: 'topology.ebs.csi.aws.com/zone',
                values: ['us-west-2a', 'us-west-2b']
              }
            ]
          }
        ]
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(3);

      expect(sections[0].rows).toEqual([
        {
          label: 'Created',
          value: expect.stringMatching(/^21d12h ago \(/)
        },
        { label: 'Name', value: 'gp3', mono: true },
        {
          label: 'Provisioner',
          value: 'ebs.csi.aws.com',
          mono: true,
          edit: {
            path: ['provisioner'],
            control: { type: 'string' },
            lockedReason: 'a StorageClass is immutable except allowVolumeExpansion'
          }
        },
        {
          label: 'Volume Binding Mode',
          value: 'WaitForFirstConsumer',
          edit: {
            path: ['volumeBindingMode'],
            control: { type: 'enum', options: ['Immediate', 'WaitForFirstConsumer'] },
            lockedReason: 'a StorageClass is immutable except allowVolumeExpansion'
          }
        },
        {
          label: 'Reclaim Policy',
          value: 'Delete',
          edit: {
            path: ['reclaimPolicy'],
            control: { type: 'enum', options: ['Delete', 'Retain'] },
            lockedReason: 'a StorageClass is immutable except allowVolumeExpansion'
          }
        },
        {
          label: 'Allow Volume Expansion',
          value: 'Yes',
          edit: {
            clearable: true,
            path: ['allowVolumeExpansion'],
            control: { type: 'bool' }
          }
        },
        { label: 'Default', value: 'Yes', tone: 'ok' },
        {
          label: 'Mount Options',
          value: 'debug',
          edit: {
            path: ['mountOptions'],
            control: { type: 'stringList' },
            lockedReason: 'a StorageClass is immutable except allowVolumeExpansion'
          }
        }
      ]);

      expect(sections[1].title).toBe('Parameters');
      expect(sections[1].table).toEqual({
        headers: ['Parameter', 'Value'],
        kinds: ['text', 'text'],
        lines: [
          ['type', 'gp3'],
          ['iops', '3000']
        ]
      });

      expect(sections[2].title).toBe('Allowed Topologies');
      expect(sections[2].table).toEqual({
        headers: ['Key', 'Values'],
        kinds: ['text', 'text'],
        lines: [['topology.ebs.csi.aws.com/zone', 'us-west-2a, us-west-2b']]
      });
    });

    it('summarizes non-default StorageClass without parameters', () => {
      const obj: KubeObject = {
        metadata: { name: 'local-sc' },
        provisioner: 'kubernetes.io/no-provisioner'
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(1);
      const defaultRow = sections[0].rows.find(r => r.label === 'Default');
      expect(defaultRow).toEqual({ label: 'Default', value: 'No', tone: 'neutral' });
    });
  });

  describe('ServiceAccount', () => {
    const ov = overviewFor('', 'ServiceAccount');
    it('is registered', () => {
      expect(ov).toBeDefined();
    });

    it('summarizes ServiceAccount with automount token, secrets and image pull secrets without values', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'deployer',
          namespace: 'ci-cd',
          creationTimestamp: '2026-10-20T00:00:00Z'
        },
        automountServiceAccountToken: false,
        secrets: [{ name: 'deployer-token-xyz' }],
        imagePullSecrets: [{ name: 'regcred' }]
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(3);

      expect(sections[0].rows).toEqual([
        {
          label: 'Created',
          value: expect.stringMatching(/^11d12h ago \(/)
        },
        { label: 'Name', value: 'deployer', mono: true },
        {
          label: 'Namespace',
          value: 'ci-cd',
          link: { kind: 'Namespace', name: 'ci-cd' }
        },
        {
          label: 'Automount Token',
          value: 'No',
          edit: {
            clearable: true,
            path: ['automountServiceAccountToken'],
            control: { type: 'bool' }
          }
        },
        { label: 'Secrets', value: '1 Secret(s)' },
        { label: 'Image Pull Secrets', value: '1 Secret(s)' }
      ]);

      expect(sections[1].title).toBe('Secrets');
      expect(sections[1].rows).toEqual([
        {
          label: 'Secret',
          value: 'deployer-token-xyz',
          mono: true,
          link: { kind: 'Secret', name: 'deployer-token-xyz', namespace: 'ci-cd' }
        }
      ]);

      expect(sections[2].title).toBe('Image Pull Secrets');
      expect(sections[2].rows).toEqual([]);
      expect(sections[2].table).toEqual({
        headers: ['Secret'],
        kinds: ['link'],
        lines: [['regcred']],
        links: [[{ kind: 'Secret', name: 'regcred', namespace: 'ci-cd' }]],
        edit: {
          path: ['imagePullSecrets'],
          columns: [{ field: ['name'], control: { type: 'string' } }],
          addable: true,
          removable: true
        }
      });
    });
  });

  describe('Role', () => {
    const ov = overviewFor('rbac.authorization.k8s.io', 'Role');
    it('is registered', () => {
      expect(ov).toBeDefined();
    });

    it('summarizes Role and its Rules as table with correct column kinds', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'secret-reader',
          namespace: 'infra',
          creationTimestamp: '2026-10-31T00:00:00Z'
        },
        rules: [
          {
            apiGroups: [''],
            resources: ['secrets', 'configmaps'],
            verbs: ['get', 'list', 'watch'],
            resourceNames: ['app-config'],
            nonResourceURLs: []
          }
        ]
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(2);

      expect(sections[0].rows).toEqual([
        {
          label: 'Created',
          value: expect.stringMatching(/^12h ago \(/)
        },
        { label: 'Name', value: 'secret-reader', mono: true },
        {
          label: 'Namespace',
          value: 'infra',
          link: { kind: 'Namespace', name: 'infra' }
        }
      ]);

      expect(sections[1].title).toBe('Rules');
      expect(sections[1].table).toEqual({
        headers: ['API Groups', 'Resources', 'Resource Names', 'Verbs', 'Non-Resource URLs'],
        kinds: ['text', 'text', 'text', 'text', 'text'],
        lines: [['""', 'secrets, configmaps', 'app-config', 'get, list, watch', '—']],
        edit: {
          path: ['rules'],
          columns: [
            { field: ['apiGroups'], control: { type: 'stringList' } },
            { field: ['resources'], control: { type: 'stringList' } },
            { field: ['resourceNames'], control: { type: 'stringList' } },
            { field: ['verbs'], control: { type: 'stringList' } },
            undefined
          ],
          addable: true,
          removable: true
        }
      });
    });
  });

  describe('RoleBinding', () => {
    const ov = overviewFor('rbac.authorization.k8s.io', 'RoleBinding');
    it('is registered', () => {
      expect(ov).toBeDefined();
    });

    it('summarizes RoleBinding with roleRef link and subjects table linking ServiceAccount', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'reader-binding',
          namespace: 'infra',
          creationTimestamp: '2026-10-31T00:00:00Z'
        },
        roleRef: {
          kind: 'Role',
          name: 'secret-reader',
          apiGroup: 'rbac.authorization.k8s.io'
        },
        subjects: [
          { kind: 'ServiceAccount', name: 'app-sa', namespace: 'infra' },
          { kind: 'User', name: 'alice', apiGroup: 'rbac.authorization.k8s.io' }
        ]
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(3);

      expect(sections[0].rows).toEqual([
        {
          label: 'Created',
          value: expect.stringMatching(/^12h ago \(/)
        },
        { label: 'Name', value: 'reader-binding', mono: true },
        {
          label: 'Namespace',
          value: 'infra',
          link: { kind: 'Namespace', name: 'infra' }
        }
      ]);

      expect(sections[1].title).toBe('Reference');
      expect(sections[1].rows).toEqual([
        {
          label: 'Kind',
          value: 'Role',
          edit: {
            path: ['roleRef', 'kind'],
            control: { type: 'enum', options: ['Role', 'ClusterRole'] },
            lockedReason: "a binding's role cannot be changed; delete and recreate it"
          }
        },
        {
          label: 'Name',
          value: 'secret-reader',
          mono: true,
          link: { kind: 'Role', name: 'secret-reader', namespace: 'infra' },
          edit: {
            path: ['roleRef', 'name'],
            control: { type: 'string' },
            lockedReason: "a binding's role cannot be changed; delete and recreate it"
          }
        },
        {
          label: 'API Group',
          value: 'rbac.authorization.k8s.io',
          edit: {
            path: ['roleRef', 'apiGroup'],
            control: { type: 'string' },
            lockedReason: "a binding's role cannot be changed; delete and recreate it"
          }
        }
      ]);

      expect(sections[2].title).toBe('Bindings');
      expect(sections[2].table).toEqual({
        headers: ['Kind', 'Name', 'Namespace', 'API Group'],
        kinds: ['text', 'link', 'text', 'text'],
        lines: [
          ['ServiceAccount', 'app-sa', 'infra', '—'],
          ['User', 'alice', 'infra', 'rbac.authorization.k8s.io']
        ],
        links: [
          [
            undefined,
            { kind: 'ServiceAccount', name: 'app-sa', namespace: 'infra' },
            undefined,
            undefined
          ],
          [undefined, undefined, undefined, undefined]
        ],
        edit: {
          path: ['subjects'],
          columns: [
            {
              field: ['kind'],
              control: { type: 'enum', options: ['User', 'Group', 'ServiceAccount'] }
            },
            { field: ['name'], control: { type: 'string' } },
            { field: ['namespace'], control: { type: 'string' } },
            undefined
          ],
          addable: true,
          removable: true
        }
      });
    });
  });

  describe('ClusterRole', () => {
    const ov = overviewFor('rbac.authorization.k8s.io', 'ClusterRole');
    it('is registered', () => {
      expect(ov).toBeDefined();
    });

    it('summarizes ClusterRole with rules and aggregation rule table', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'aggregate-admin',
          creationTimestamp: '2026-10-20T00:00:00Z'
        },
        rules: [
          {
            apiGroups: [''],
            resources: ['nodes', 'nodes/status'],
            verbs: ['get', 'list', 'watch']
          }
        ],
        aggregationRule: {
          clusterRoleSelectors: [
            {
              matchLabels: { 'rbac.example.com/aggregate-to-admin': 'true' },
              matchExpressions: [{ key: 'tier', operator: 'In', values: ['admin'] }]
            }
          ]
        }
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(3);

      expect(sections[0].rows).toEqual([
        {
          label: 'Created',
          value: expect.stringMatching(/^11d12h ago \(/)
        },
        { label: 'Name', value: 'aggregate-admin', mono: true }
      ]);

      expect(sections[1].title).toBe('Rules');
      expect(sections[1].table).toEqual({
        headers: ['API Groups', 'Resources', 'Resource Names', 'Verbs', 'Non-Resource URLs'],
        kinds: ['text', 'text', 'text', 'text', 'text'],
        lines: [['""', 'nodes, nodes/status', '—', 'get, list, watch', '—']],
        edit: {
          path: ['rules'],
          columns: [
            { field: ['apiGroups'], control: { type: 'stringList' } },
            { field: ['resources'], control: { type: 'stringList' } },
            { field: ['resourceNames'], control: { type: 'stringList' } },
            { field: ['verbs'], control: { type: 'stringList' } },
            undefined
          ],
          addable: true,
          removable: true
        }
      });

      expect(sections[2].title).toBe('Aggregation Rule');
      expect(sections[2].table).toEqual({
        headers: ['Match Labels', 'Match Expressions'],
        kinds: ['text', 'text'],
        lines: [['rbac.example.com/aggregate-to-admin=true', 'tier In admin']]
      });
    });
  });

  describe('ClusterRoleBinding', () => {
    const ov = overviewFor('rbac.authorization.k8s.io', 'ClusterRoleBinding');
    it('is registered', () => {
      expect(ov).toBeDefined();
    });

    it('summarizes ClusterRoleBinding with linked ServiceAccount subject', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'cluster-view-binding',
          creationTimestamp: '2026-10-20T00:00:00Z'
        },
        roleRef: {
          kind: 'ClusterRole',
          name: 'view',
          apiGroup: 'rbac.authorization.k8s.io'
        },
        subjects: [
          { kind: 'ServiceAccount', name: 'cluster-sa', namespace: 'kube-system' },
          { kind: 'Group', name: 'developers', namespace: 'default' }
        ]
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(3);

      expect(sections[0].rows).toEqual([
        {
          label: 'Created',
          value: expect.stringMatching(/^11d12h ago \(/)
        },
        { label: 'Name', value: 'cluster-view-binding', mono: true }
      ]);

      expect(sections[1].title).toBe('Reference');
      expect(sections[1].rows[1]).toEqual({
        label: 'Name',
        value: 'view',
        mono: true,
        link: { kind: 'ClusterRole', name: 'view' },
        edit: {
          path: ['roleRef', 'name'],
          control: { type: 'string' },
          lockedReason: "a binding's role cannot be changed; delete and recreate it"
        }
      });

      expect(sections[2].title).toBe('Bindings');
      expect(sections[2].table?.headers).toEqual(['Kind', 'Name', 'Namespace', 'API Group']);
      expect(sections[2].table?.kinds).toEqual(['text', 'link', 'text', 'text']);
      expect(sections[2].table?.lines).toEqual([
        ['ServiceAccount', 'cluster-sa', 'kube-system', '—'],
        ['Group', 'developers', 'default', '—']
      ]);
      expect(sections[2].table?.links).toEqual([
        [
          undefined,
          { kind: 'ServiceAccount', name: 'cluster-sa', namespace: 'kube-system' },
          undefined,
          undefined
        ],
        [undefined, undefined, undefined, undefined]
      ]);
      expect(sections[2].table?.edit).toEqual({
        path: ['subjects'],
        columns: [
          {
            field: ['kind'],
            control: { type: 'enum', options: ['User', 'Group', 'ServiceAccount'] }
          },
          { field: ['name'], control: { type: 'string' } },
          { field: ['namespace'], control: { type: 'string' } },
          undefined
        ],
        addable: true,
        removable: true
      });
    });
  });

  describe('Node', () => {
    const ov = overviewFor('', 'Node');
    it('is registered', () => {
      expect(ov).toBeDefined();
    });

    it('summarizes Node with addresses table, capacity & allocatable table, conditions, taints, system info, images and volumes', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'worker-1',
          creationTimestamp: '2026-10-01T00:00:00Z'
        },
        spec: {
          unschedulable: true,
          podCIDR: '10.244.1.0/24',
          providerID: 'aws:///i-0123456789abcdef0',
          taints: [{ key: 'node.kubernetes.io/unschedulable', effect: 'NoSchedule' }]
        },
        status: {
          addresses: [
            { type: 'InternalIP', address: '192.168.1.50' },
            { type: 'Hostname', address: 'worker-1.local' }
          ],
          nodeInfo: {
            operatingSystem: 'linux',
            architecture: 'amd64',
            osImage: 'Ubuntu 24.04 LTS',
            kernelVersion: '6.8.0-45-generic',
            containerRuntimeVersion: 'containerd://1.7.20',
            kubeletVersion: 'v1.30.2',
            kubeProxyVersion: 'v1.30.2',
            bootID: 'boot-xyz',
            machineID: 'mach-abc',
            systemUUID: 'uuid-123'
          },
          conditions: [
            {
              type: 'Ready',
              status: 'True',
              reason: 'KubeletReady',
              message: 'kubelet is posting ready status',
              lastHeartbeatTime: '2026-10-31T11:59:00Z'
            }
          ],
          capacity: {
            cpu: '8',
            memory: '32Gi',
            'ephemeral-storage': '200Gi',
            'hugepages-1Gi': '0',
            'hugepages-2Mi': '0',
            pods: '110'
          },
          allocatable: {
            cpu: '7.8',
            memory: '31Gi',
            'ephemeral-storage': '180Gi',
            'hugepages-1Gi': '0',
            'hugepages-2Mi': '0',
            pods: '110'
          },
          images: [{ names: ['docker.io/library/nginx:latest'], sizeBytes: 142000000 }],
          volumesAttached: [{ name: 'pvc-vol-1', devicePath: '/dev/xvdf' }],
          volumesInUse: ['kubernetes.io/csi/ebs.csi.aws.com^vol-999']
        }
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(8);

      // 0. Properties
      expect(sections[0].title).toBeUndefined();
      expect(sections[0].rows).toEqual([
        {
          label: 'Created',
          value: expect.stringMatching(/^30d12h ago \(/)
        },
        { label: 'Name', value: 'worker-1', mono: true },
        {
          label: 'Unschedulable',
          value: 'Yes',
          tone: 'warn',
          edit: {
            clearable: true,
            path: ['spec', 'unschedulable'],
            control: { type: 'bool' }
          }
        },
        {
          label: 'Pod CIDR',
          value: '10.244.1.0/24',
          mono: true,
          edit: {
            path: ['spec', 'podCIDR'],
            control: { type: 'string' },
            lockedReason: 'cannot be changed after creation'
          }
        },
        {
          label: 'Provider ID',
          value: 'aws:///i-0123456789abcdef0',
          edit: {
            path: ['spec', 'providerID'],
            control: { type: 'string' },
            lockedReason: 'cannot be changed after creation'
          }
        }
      ]);

      // 1. Addresses table
      expect(sections[1].title).toBe('Addresses');
      expect(sections[1].table).toEqual({
        headers: ['Type', 'Address'],
        kinds: ['text', 'text'],
        lines: [
          ['InternalIP', '192.168.1.50'],
          ['Hostname', 'worker-1.local']
        ]
      });

      // 2. Capacity & Allocatable table
      expect(sections[2].title).toBe('Capacity & Allocatable');
      expect(sections[2].table).toEqual({
        headers: ['Resource', 'Capacity', 'Allocatable'],
        kinds: ['text', 'text', 'text'],
        lines: [
          ['CPU', '8', '7.8'],
          ['Memory', '32 GiB', '31 GiB'],
          ['Ephemeral Storage', '200 GiB', '180 GiB'],
          ['Hugepages-1Gi', '0', '0'],
          ['Hugepages-2Mi', '0', '0'],
          ['Pods', '110', '110']
        ]
      });

      // 3. Conditions table
      expect(sections[3].title).toBe('Conditions');
      expect(sections[3].table).toEqual({
        headers: ['Type', 'Status', 'Reason', 'Message', 'Last Heartbeat'],
        kinds: ['text', 'status', 'text', 'text', 'text'],
        lines: [
          [
            'Ready',
            'True',
            'KubeletReady',
            'kubelet is posting ready status',
            '2026-10-31 11:59:00'
          ]
        ]
      });

      // 4. Taints table
      expect(sections[4].title).toBe('Taints');
      expect(sections[4].table).toEqual({
        headers: ['Key', 'Value', 'Effect'],
        kinds: ['text', 'text', 'text'],
        lines: [['node.kubernetes.io/unschedulable', '—', 'NoSchedule']],
        edit: {
          path: ['spec', 'taints'],
          columns: [
            { field: ['key'], control: { type: 'string' } },
            { field: ['value'], control: { type: 'string' } },
            {
              field: ['effect'],
              control: {
                type: 'enum',
                options: ['NoSchedule', 'PreferNoSchedule', 'NoExecute']
              }
            }
          ],
          addable: true,
          removable: true,
          newItem: { effect: 'NoSchedule' }
        }
      });

      // 5. System Info
      expect(sections[5].title).toBe('System Info');
      expect(sections[5].rows).toEqual([
        { label: 'OS Image', value: 'Ubuntu 24.04 LTS' },
        { label: 'Kernel version', value: '6.8.0-45-generic' },
        { label: 'Container runtime', value: 'containerd://1.7.20' },
        { label: 'Kubelet version', value: 'v1.30.2' },
        { label: 'Kube-proxy version', value: 'v1.30.2' },
        { label: 'Architecture', value: 'amd64' },
        { label: 'Operating system', value: 'linux' },
        { label: 'Boot ID', value: 'boot-xyz', mono: true },
        { label: 'Machine ID', value: 'mach-abc', mono: true },
        { label: 'System UUID', value: 'uuid-123', mono: true }
      ]);

      // 6. Images table (collapsed)
      expect(sections[6].title).toBe('Images');
      expect(sections[6].collapsed).toBe(true);
      expect(sections[6].table?.headers).toEqual(['Names', 'Size']);
      expect(sections[6].table?.lines).toEqual([['docker.io/library/nginx:latest', '135.4 MiB']]);

      // 7. Volumes table (collapsed)
      expect(sections[7].title).toBe('Volumes');
      expect(sections[7].collapsed).toBe(true);
      expect(sections[7].table?.headers).toEqual(['Volume', 'Status', 'Device Path']);
      expect(sections[7].table?.lines).toEqual([
        ['pvc-vol-1', 'Attached', '/dev/xvdf'],
        ['kubernetes.io/csi/ebs.csi.aws.com^vol-999', 'In Use', '—']
      ]);
    });
  });

  describe('Namespace', () => {
    const ov = overviewFor('', 'Namespace');
    it('is registered', () => {
      expect(ov).toBeDefined();
    });

    it('summarizes Namespace properties with active ok tone', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'staging',
          creationTimestamp: '2026-10-31T06:00:00Z'
        },
        status: {
          phase: 'Active'
        }
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(1);
      expect(sections[0].rows).toEqual([
        {
          label: 'Created',
          value: expect.stringMatching(/^6h ago \(/)
        },
        { label: 'Name', value: 'staging', mono: true },
        { label: 'Status', value: 'Active', tone: 'ok' }
      ]);
    });

    it('summarizes terminating Namespace with warn tone', () => {
      const obj: KubeObject = {
        metadata: { name: 'old-ns' },
        status: { phase: 'Terminating' }
      };

      const sections = ov!.summarize(obj, ctx);
      const statusRow = sections[0].rows.find(r => r.label === 'Status');
      expect(statusRow).toEqual({ label: 'Status', value: 'Terminating', tone: 'warn' });
    });
  });

  describe('Event', () => {
    const ov = overviewFor('', 'Event');
    it('is registered', () => {
      expect(ov).toBeDefined();
    });

    it('summarizes core v1 Event and involved object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'pod-ev.12345',
          namespace: 'default',
          creationTimestamp: '2026-10-31T11:50:00Z'
        },
        type: 'Warning',
        message: 'Back-off restarting failed container',
        reason: 'CrashLoopBackOff',
        source: { component: 'kubelet', host: 'node-1' },
        firstTimestamp: '2026-10-31T11:40:00Z',
        lastTimestamp: '2026-10-31T11:50:00Z',
        eventTime: '2026-10-31T11:50:00Z',
        count: 5,
        action: 'Restart',
        involvedObject: {
          kind: 'Pod',
          name: 'backend-pod',
          namespace: 'default',
          apiVersion: 'v1',
          fieldPath: 'spec.containers{backend}'
        }
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(2);

      expect(sections[0].rows).toEqual([
        { label: 'Created', value: '10m ago' },
        { label: 'Name', value: 'pod-ev.12345', mono: true },
        {
          label: 'Namespace',
          value: 'default',
          link: { kind: 'Namespace', name: 'default' }
        },
        { label: 'Message', value: 'Back-off restarting failed container' },
        { label: 'Reason', value: 'CrashLoopBackOff' },
        { label: 'Source', value: 'kubelet' },
        { label: 'First seen', value: '20m ago' },
        { label: 'Last seen', value: '10m ago' },
        { label: 'Event Time', value: '10m ago' },
        { label: 'Count', value: '5' },
        { label: 'Type', value: 'Warning', tone: 'warn' },
        { label: 'Action', value: 'Restart' },
        { label: 'Reporting Instance', value: 'node-1' }
      ]);

      expect(sections[1].title).toBe('Involved object');
      expect(sections[1].rows).toEqual([
        {
          label: 'Name',
          value: 'backend-pod',
          mono: true,
          link: { kind: 'Pod', name: 'backend-pod', namespace: 'default' }
        },
        {
          label: 'Namespace',
          value: 'default',
          link: { kind: 'Namespace', name: 'default' }
        },
        { label: 'Kind', value: 'Pod' },
        { label: 'API Version', value: 'v1', mono: true },
        { label: 'Field Path', value: 'spec.containers{backend}' }
      ]);
    });

    it('summarizes events.k8s.io Event with regarding and related object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'events-k8s-io-01',
          namespace: 'kube-system'
        },
        type: 'Normal',
        note: 'Leader election attained',
        reason: 'LeaderElection',
        reportingController: 'kube-controller-manager',
        reportingInstance: 'controller-manager-host',
        regarding: {
          kind: 'Lease',
          name: 'kube-controller-manager',
          namespace: 'kube-system'
        },
        related: {
          kind: 'Pod',
          name: 'kube-controller-manager-master',
          namespace: 'kube-system'
        }
      };

      const sections = ov!.summarize(obj, ctx);
      expect(sections).toHaveLength(3);

      expect(sections[1].title).toBe('Involved object');
      expect(sections[1].rows).toEqual([
        {
          label: 'Name',
          value: 'kube-controller-manager',
          mono: true,
          link: { kind: 'Lease', name: 'kube-controller-manager', namespace: 'kube-system' }
        },
        {
          label: 'Namespace',
          value: 'kube-system',
          link: { kind: 'Namespace', name: 'kube-system' }
        },
        { label: 'Kind', value: 'Lease' }
      ]);

      expect(sections[2].title).toBe('Related object');
      expect(sections[2].rows).toEqual([
        {
          label: 'Name',
          value: 'kube-controller-manager-master',
          mono: true,
          link: { kind: 'Pod', name: 'kube-controller-manager-master', namespace: 'kube-system' }
        },
        {
          label: 'Namespace',
          value: 'kube-system',
          link: { kind: 'Namespace', name: 'kube-system' }
        },
        { label: 'Kind', value: 'Pod' }
      ]);
    });
  });

  describe('Rule 7: editable overview descriptor contract tests', () => {
    describe('PersistentVolumeClaim descriptors', () => {
      const ov = overviewFor('', 'PersistentVolumeClaim')!;
      const sample: KubeObject = {
        metadata: {
          name: 'db-pvc',
          namespace: 'postgres',
          creationTimestamp: '2026-10-30T12:00:00Z',
          finalizers: ['kubernetes.io/pvc-protection']
        },
        spec: {
          volumeName: 'pv-storage-01',
          volumeMode: 'Filesystem',
          accessModes: ['ReadWriteOnce'],
          storageClassName: 'fast-ssd',
          resources: { requests: { storage: '20Gi' } },
          selector: { matchLabels: { app: 'postgres' } }
        },
        status: {
          phase: 'Bound',
          capacity: { storage: '20Gi' }
        }
      };

      const expectedRows = [
        { label: 'Access Modes', controlType: 'stringList', locked: true },
        { label: 'Storage Class Name', controlType: 'string', locked: true },
        { label: 'Volume', controlType: 'string', locked: true },
        { label: 'Storage', controlType: 'quantity', locked: false },
        { label: 'Volume Mode', controlType: 'enum', locked: true }
      ];

      it('lists each row label that must carry an edit with correct control.type', () => {
        const sections = ov.summarize(sample, ctx);
        const rows = sections.flatMap(s => s.rows);

        for (const exp of expectedRows) {
          const row = rows.find(r => r.label === exp.label);
          expect(row, `Missing row with label: ${exp.label}`).toBeDefined();
          expect(row?.edit?.control.type).toBe(exp.controlType);
        }
      });

      it('asserts valueAtPath is defined for non-unset edits and immutable fields are locked', () => {
        const sections = ov.summarize(sample, ctx);
        const rows = sections.flatMap(s => s.rows);

        for (const exp of expectedRows) {
          const row = rows.find(r => r.label === exp.label)!;
          expect(valueAtPath(sample, row.edit!.path)).not.toBeUndefined();
          if (exp.locked) {
            expect(row.edit?.lockedReason).toBe('cannot be changed after creation');
          } else {
            expect(row.edit?.lockedReason).toBeUndefined();
          }
        }
      });

      it('asserts no row under Status, metadata, Pods, or Selector has an edit', () => {
        const sections = ov.summarize(sample, ctx);
        const nonEditableLabels = [
          'Created',
          'Name',
          'Namespace',
          'Finalizers',
          'Pods',
          'Status',
          'Match Labels',
          'Match Expressions'
        ];
        const rows = sections.flatMap(s => s.rows);
        for (const label of nonEditableLabels) {
          const row = rows.find(r => r.label === label);
          if (row) {
            expect(row.edit, `Row ${label} should not have an edit`).toBeUndefined();
          }
        }
      });

      it('handles distinct requested capacity vs status capacity correctly', () => {
        const distinctSample: KubeObject = {
          metadata: { name: 'resized-pvc', namespace: 'default' },
          spec: { resources: { requests: { storage: '50Gi' } } },
          status: { phase: 'Bound', capacity: { storage: '20Gi' } }
        };
        const sections = ov.summarize(distinctSample, ctx);
        const rows = sections.flatMap(s => s.rows);

        const storageRow = rows.find(r => r.label === 'Storage');
        const reqRow = rows.find(r => r.label === 'Requested Capacity');
        const capRow = rows.find(r => r.label === 'Capacity');

        expect(storageRow?.edit).toBeUndefined();
        expect(capRow?.edit).toBeUndefined();
        expect(reqRow?.edit).toEqual({
          path: ['spec', 'resources', 'requests', 'storage'],
          control: { type: 'quantity' }
        });
        expect(valueAtPath(distinctSample, reqRow!.edit!.path)).toBe('50Gi');
      });
    });

    describe('PersistentVolume descriptors', () => {
      const ov = overviewFor('', 'PersistentVolume')!;
      const sample: KubeObject = {
        metadata: {
          name: 'pvc-9a8b7c',
          creationTimestamp: '2026-10-25T12:00:00Z',
          finalizers: ['kubernetes.io/pv-protection']
        },
        spec: {
          capacity: { storage: '100Gi' },
          accessModes: ['ReadWriteMany'],
          persistentVolumeReclaimPolicy: 'Retain',
          storageClassName: 'nfs-client',
          volumeMode: 'Filesystem',
          mountOptions: ['hard', 'nfsvers=4.1'],
          csi: {
            driver: 'nfs.csi.k8s.io',
            volumeHandle: 'nfs-vol-handle-99',
            fsType: 'ext4',
            readOnly: false
          },
          claimRef: { kind: 'PersistentVolumeClaim', name: 'media-pvc', namespace: 'media' },
          nodeAffinity: {
            required: {
              nodeSelectorTerms: [
                {
                  matchExpressions: [
                    { key: 'topology.kubernetes.io/zone', operator: 'In', values: ['us-east-1a'] }
                  ]
                }
              ]
            }
          }
        },
        status: { phase: 'Bound' }
      };

      const expectedRows = [
        { label: 'Capacity', controlType: 'quantity', locked: false },
        { label: 'Access Modes', controlType: 'stringList', locked: false },
        { label: 'Reclaim Policy', controlType: 'enum', locked: false },
        { label: 'Storage Class Name', controlType: 'string', locked: false },
        { label: 'Volume Mode', controlType: 'enum', locked: true },
        { label: 'Mount Options', controlType: 'stringList', locked: false },
        { label: 'Source Provider', controlType: 'string', locked: true }
      ];

      it('lists each row label that must carry an edit and validates path & lockedReason', () => {
        const sections = ov.summarize(sample, ctx);
        const rows = sections.flatMap(s => s.rows);

        for (const exp of expectedRows) {
          const row = rows.find(r => r.label === exp.label);
          expect(row, `Missing row with label: ${exp.label}`).toBeDefined();
          expect(row?.edit?.control.type).toBe(exp.controlType);
          expect(valueAtPath(sample, row!.edit!.path)).not.toBeUndefined();
          if (exp.locked) {
            expect(row?.edit?.lockedReason).toBe('cannot be changed after creation');
          } else {
            expect(row?.edit?.lockedReason).toBeUndefined();
          }
        }
      });

      it('asserts no row under Status, Claim, Driver details, or Node Affinity table has an edit', () => {
        const sections = ov.summarize(sample, ctx);
        const rows = sections.flatMap(s => s.rows);
        const nonEditable = [
          'Created',
          'Name',
          'Finalizers',
          'Status',
          'Driver',
          'Volume Handle',
          'FS Type',
          'Read Only',
          'Type'
        ];
        for (const label of nonEditable) {
          const row = rows.find(r => r.label === label);
          if (row) {
            expect(row.edit, `Row ${label} should not have an edit`).toBeUndefined();
          }
        }
        const nodeAffinitySec = sections.find(s => s.title === 'Node Affinity');
        expect(nodeAffinitySec?.table?.edit).toBeUndefined();
      });

      it('asserts unset mountOptions appears when absent and is replaced when present', () => {
        const absentSample: KubeObject = {
          metadata: { name: 'pv-no-mount' },
          spec: { capacity: { storage: '10Gi' } }
        };
        const absentSections = ov.summarize(absentSample, ctx);
        const absentRows = absentSections[0].rows.filter(r => r.label === 'Mount Options');
        expect(absentRows).toHaveLength(1);
        expect(absentRows[0].value).toBe('—');
        expect(absentRows[0].edit?.unset).toBe(true);
        expect(absentRows[0].edit?.clearable).toBe(true);

        const presentSections = ov.summarize(sample, ctx);
        const presentRows = presentSections[0].rows.filter(r => r.label === 'Mount Options');
        expect(presentRows).toHaveLength(1);
        expect(presentRows[0].value).toBe('hard, nfsvers=4.1');
        expect(presentRows[0].edit?.unset).toBeUndefined();
      });
    });

    describe('StorageClass descriptors', () => {
      const ov = overviewFor('storage.k8s.io', 'StorageClass')!;
      const sample: KubeObject = {
        metadata: {
          name: 'gp3',
          creationTimestamp: '2026-10-10T00:00:00Z',
          annotations: { 'storageclass.kubernetes.io/is-default-class': 'true' }
        },
        provisioner: 'ebs.csi.aws.com',
        volumeBindingMode: 'WaitForFirstConsumer',
        reclaimPolicy: 'Delete',
        allowVolumeExpansion: true,
        mountOptions: ['debug'],
        parameters: { type: 'gp3', iops: '3000' }
      };

      const expectedRows = [
        { label: 'Provisioner', controlType: 'string', locked: true },
        { label: 'Volume Binding Mode', controlType: 'enum', locked: true },
        { label: 'Reclaim Policy', controlType: 'enum', locked: true },
        { label: 'Allow Volume Expansion', controlType: 'bool', locked: false },
        { label: 'Mount Options', controlType: 'stringList', locked: true }
      ];

      it('lists each row label that must carry an edit and validates path & lockedReason', () => {
        const sections = ov.summarize(sample, ctx);
        const rows = sections.flatMap(s => s.rows);

        for (const exp of expectedRows) {
          const row = rows.find(r => r.label === exp.label);
          expect(row, `Missing row with label: ${exp.label}`).toBeDefined();
          expect(row?.edit?.control.type).toBe(exp.controlType);
          expect(valueAtPath(sample, row!.edit!.path)).not.toBeUndefined();
          if (exp.locked) {
            expect(row?.edit?.lockedReason).toBe(
              'a StorageClass is immutable except allowVolumeExpansion'
            );
          } else {
            expect(row?.edit?.lockedReason).toBeUndefined();
          }
        }
      });

      it('asserts no row under Default, Name, Created or Parameters table has an edit', () => {
        const sections = ov.summarize(sample, ctx);
        const rows = sections.flatMap(s => s.rows);
        for (const label of ['Created', 'Name', 'Default']) {
          const row = rows.find(r => r.label === label);
          expect(row?.edit).toBeUndefined();
        }
        const paramSec = sections.find(s => s.title === 'Parameters');
        expect(paramSec?.table?.edit).toBeUndefined();
      });

      it('asserts unset allowVolumeExpansion appears when absent and is replaced when present', () => {
        const absentSample: KubeObject = {
          metadata: { name: 'sc-default' },
          provisioner: 'ebs.csi.aws.com'
        };
        const absentSections = ov.summarize(absentSample, ctx);
        const absentRows = absentSections[0].rows.filter(r => r.label === 'Allow Volume Expansion');
        expect(absentRows).toHaveLength(1);
        expect(absentRows[0].value).toBe('—');
        expect(absentRows[0].edit?.unset).toBe(true);
        expect(absentRows[0].edit?.clearable).toBe(true);

        const presentSections = ov.summarize(sample, ctx);
        const presentRows = presentSections[0].rows.filter(
          r => r.label === 'Allow Volume Expansion'
        );
        expect(presentRows).toHaveLength(1);
        expect(presentRows[0].value).toBe('Yes');
        expect(presentRows[0].edit?.unset).toBeUndefined();
      });
    });

    describe('ServiceAccount descriptors', () => {
      const ov = overviewFor('', 'ServiceAccount')!;
      const sample: KubeObject = {
        metadata: {
          name: 'deployer',
          namespace: 'ci-cd',
          creationTimestamp: '2026-10-20T00:00:00Z'
        },
        automountServiceAccountToken: true,
        secrets: [{ name: 'deployer-token-xyz' }],
        imagePullSecrets: [{ name: 'regcred' }]
      };

      it('marks automountServiceAccountToken with bool control and valid path', () => {
        const sections = ov.summarize(sample, ctx);
        const row = sections[0].rows.find(r => r.label === 'Automount Token');
        expect(row).toBeDefined();
        expect(row?.edit?.control.type).toBe('bool');
        expect(row?.edit?.clearable).toBe(true);
        expect(row?.edit?.lockedReason).toBeUndefined();
        expect(valueAtPath(sample, row!.edit!.path)).toBe(true);
      });

      it('asserts Image Pull Secrets table has edit descriptor and Secrets section is read-only', () => {
        const sections = ov.summarize(sample, ctx);
        const imgSec = sections.find(s => s.title === 'Image Pull Secrets');
        expect(imgSec?.table?.edit).toBeDefined();
        expect(imgSec?.table?.edit?.path).toEqual(['imagePullSecrets']);
        expect(imgSec?.table?.edit?.key).toBeUndefined();
        expect(imgSec?.table?.edit?.addable).toBe(true);
        expect(imgSec?.table?.edit?.removable).toBe(true);
        expect(imgSec?.table?.edit?.columns).toEqual([
          { field: ['name'], control: { type: 'string' } }
        ]);
        expect(valueAtPath(sample, imgSec!.table!.edit!.path)).toEqual([{ name: 'regcred' }]);

        const secSec = sections.find(s => s.title === 'Secrets');
        expect(secSec?.table?.edit).toBeUndefined();
        for (const r of secSec?.rows ?? []) {
          expect(r.edit).toBeUndefined();
        }
      });

      it('asserts unset automountToken appears when absent and is replaced when present', () => {
        const absentSample: KubeObject = { metadata: { name: 'default-sa' } };
        const absentSections = ov.summarize(absentSample, ctx);
        const row = absentSections[0].rows.find(r => r.label === 'Automount Token');
        expect(row?.value).toBe('Yes');
        expect(row?.edit?.unset).toBe(true);

        const presentSections = ov.summarize(sample, ctx);
        const presentRow = presentSections[0].rows.find(r => r.label === 'Automount Token');
        expect(presentRow?.value).toBe('Yes');
        expect(presentRow?.edit?.unset).toBeUndefined();
      });
    });

    describe('Role and ClusterRole descriptors', () => {
      const roleOv = overviewFor('rbac.authorization.k8s.io', 'Role')!;
      const clusterRoleOv = overviewFor('rbac.authorization.k8s.io', 'ClusterRole')!;

      const roleSample: KubeObject = {
        metadata: {
          name: 'secret-reader',
          namespace: 'infra',
          creationTimestamp: '2026-10-31T00:00:00Z'
        },
        rules: [
          {
            apiGroups: [''],
            resources: ['secrets', 'configmaps'],
            verbs: ['get', 'list', 'watch'],
            resourceNames: ['app-config'],
            nonResourceURLs: []
          }
        ]
      };

      const clusterRoleSample: KubeObject = {
        metadata: { name: 'aggregate-admin', creationTimestamp: '2026-10-20T00:00:00Z' },
        rules: [
          {
            apiGroups: [''],
            resources: ['nodes'],
            verbs: ['get', 'list', 'watch'],
            resourceNames: ['node-1'],
            nonResourceURLs: []
          }
        ],
        aggregationRule: {
          clusterRoleSelectors: [{ matchLabels: { 'rbac.example.com/aggregate-to-admin': 'true' } }]
        }
      };

      it('asserts Role Rules table has edit with 4 stringList columns and position addressing', () => {
        const sections = roleOv.summarize(roleSample, ctx);
        const rulesSec = sections.find(s => s.title === 'Rules');
        expect(rulesSec?.table?.edit).toBeDefined();
        expect(rulesSec?.table?.edit?.path).toEqual(['rules']);
        expect(rulesSec?.table?.edit?.key).toBeUndefined();
        expect(rulesSec?.table?.edit?.addable).toBe(true);
        expect(rulesSec?.table?.edit?.removable).toBe(true);
        expect(rulesSec?.table?.edit?.columns).toEqual([
          { field: ['apiGroups'], control: { type: 'stringList' } },
          { field: ['resources'], control: { type: 'stringList' } },
          { field: ['resourceNames'], control: { type: 'stringList' } },
          { field: ['verbs'], control: { type: 'stringList' } },
          undefined
        ]);
        expect(valueAtPath(roleSample, rulesSec!.table!.edit!.path)).not.toBeUndefined();
      });

      it('asserts ClusterRole Rules table has edit and Aggregation Rule table is read-only', () => {
        const sections = clusterRoleOv.summarize(clusterRoleSample, ctx);
        const rulesSec = sections.find(s => s.title === 'Rules');
        expect(rulesSec?.table?.edit).toBeDefined();
        expect(rulesSec?.table?.edit?.columns).toEqual([
          { field: ['apiGroups'], control: { type: 'stringList' } },
          { field: ['resources'], control: { type: 'stringList' } },
          { field: ['resourceNames'], control: { type: 'stringList' } },
          { field: ['verbs'], control: { type: 'stringList' } },
          undefined
        ]);

        const aggSec = sections.find(s => s.title === 'Aggregation Rule');
        expect(aggSec?.table?.edit).toBeUndefined();
      });

      it('asserts properties rows on Role and ClusterRole have no edit', () => {
        for (const [ov, sample] of [
          [roleOv, roleSample],
          [clusterRoleOv, clusterRoleSample]
        ] as const) {
          const sections = ov.summarize(sample, ctx);
          for (const row of sections[0].rows) {
            expect(row.edit).toBeUndefined();
          }
        }
      });
    });

    describe('RoleBinding and ClusterRoleBinding descriptors', () => {
      const rbOv = overviewFor('rbac.authorization.k8s.io', 'RoleBinding')!;
      const crbOv = overviewFor('rbac.authorization.k8s.io', 'ClusterRoleBinding')!;

      const rbSample: KubeObject = {
        metadata: {
          name: 'reader-binding',
          namespace: 'infra',
          creationTimestamp: '2026-10-31T00:00:00Z'
        },
        roleRef: {
          kind: 'Role',
          name: 'secret-reader',
          apiGroup: 'rbac.authorization.k8s.io'
        },
        subjects: [
          { kind: 'ServiceAccount', name: 'app-sa', namespace: 'infra' },
          { kind: 'User', name: 'alice', apiGroup: 'rbac.authorization.k8s.io' }
        ]
      };

      const crbSample: KubeObject = {
        metadata: { name: 'cluster-view-binding', creationTimestamp: '2026-10-20T00:00:00Z' },
        roleRef: {
          kind: 'ClusterRole',
          name: 'view',
          apiGroup: 'rbac.authorization.k8s.io'
        },
        subjects: [{ kind: 'ServiceAccount', name: 'cluster-sa', namespace: 'kube-system' }]
      };

      it('asserts roleRef fields are locked on RoleBinding and ClusterRoleBinding', () => {
        const expectedRoleRefRows = [
          { label: 'Kind', controlType: 'enum', path: ['roleRef', 'kind'] },
          { label: 'Name', controlType: 'string', path: ['roleRef', 'name'] },
          { label: 'API Group', controlType: 'string', path: ['roleRef', 'apiGroup'] }
        ];

        for (const [ov, sample] of [
          [rbOv, rbSample],
          [crbOv, crbSample]
        ] as const) {
          const sections = ov.summarize(sample, ctx);
          const refSec = sections.find(s => s.title === 'Reference')!;
          for (const exp of expectedRoleRefRows) {
            const row = refSec.rows.find(r => r.label === exp.label);
            expect(row, `Missing row ${exp.label}`).toBeDefined();
            expect(row?.edit?.control.type).toBe(exp.controlType);
            expect(row?.edit?.lockedReason).toBe(
              "a binding's role cannot be changed; delete and recreate it"
            );
            expect(valueAtPath(sample, row!.edit!.path)).not.toBeUndefined();
          }
        }
      });

      it('asserts Bindings table has edit with Kind, Name, Namespace columns and position addressing', () => {
        for (const [ov, sample] of [
          [rbOv, rbSample],
          [crbOv, crbSample]
        ] as const) {
          const sections = ov.summarize(sample, ctx);
          const bindSec = sections.find(s => s.title === 'Bindings')!;
          expect(bindSec.table?.edit).toBeDefined();
          expect(bindSec.table?.edit?.path).toEqual(['subjects']);
          expect(bindSec.table?.edit?.key).toBeUndefined();
          expect(bindSec.table?.edit?.addable).toBe(true);
          expect(bindSec.table?.edit?.removable).toBe(true);
          expect(bindSec.table?.edit?.columns).toEqual([
            {
              field: ['kind'],
              control: { type: 'enum', options: ['User', 'Group', 'ServiceAccount'] }
            },
            { field: ['name'], control: { type: 'string' } },
            { field: ['namespace'], control: { type: 'string' } },
            undefined
          ]);
          expect(valueAtPath(sample, bindSec.table!.edit!.path)).not.toBeUndefined();
        }
      });

      it('asserts properties section rows have no edit', () => {
        for (const [ov, sample] of [
          [rbOv, rbSample],
          [crbOv, crbSample]
        ] as const) {
          const sections = ov.summarize(sample, ctx);
          for (const row of sections[0].rows) {
            expect(row.edit).toBeUndefined();
          }
        }
      });
    });

    describe('Node descriptors', () => {
      const ov = overviewFor('', 'Node')!;
      const sample: KubeObject = {
        metadata: {
          name: 'worker-1',
          creationTimestamp: '2026-10-01T00:00:00Z'
        },
        spec: {
          unschedulable: true,
          podCIDR: '10.244.1.0/24',
          podCIDRs: ['10.244.1.0/24', 'fd00:1::1/64'],
          providerID: 'aws:///i-0123456789abcdef0',
          taints: [{ key: 'node.kubernetes.io/unschedulable', effect: 'NoSchedule' }]
        },
        status: {
          addresses: [{ type: 'InternalIP', address: '192.168.1.50' }],
          conditions: [{ type: 'Ready', status: 'True' }]
        }
      };

      const expectedRows = [
        { label: 'Unschedulable', controlType: 'bool', locked: false },
        { label: 'Pod CIDR', controlType: 'string', locked: true },
        { label: 'Pod CIDRs', controlType: 'stringList', locked: true },
        { label: 'Provider ID', controlType: 'string', locked: true }
      ];

      it('lists each row label that must carry an edit and validates path & lockedReason', () => {
        const sections = ov.summarize(sample, ctx);
        const rows = sections[0].rows;

        for (const exp of expectedRows) {
          const row = rows.find(r => r.label === exp.label);
          expect(row, `Missing row with label: ${exp.label}`).toBeDefined();
          expect(row?.edit?.control.type).toBe(exp.controlType);
          expect(valueAtPath(sample, row!.edit!.path)).not.toBeUndefined();
          if (exp.locked) {
            expect(row?.edit?.lockedReason).toBe('cannot be changed after creation');
          } else {
            expect(row?.edit?.lockedReason).toBeUndefined();
          }
        }
      });

      it('asserts Taints table has edit descriptor with Key, Value, Effect columns', () => {
        const sections = ov.summarize(sample, ctx);
        const taintsSec = sections.find(s => s.title === 'Taints');
        expect(taintsSec?.table?.edit).toBeDefined();
        expect(taintsSec?.table?.edit?.path).toEqual(['spec', 'taints']);
        expect(taintsSec?.table?.edit?.key).toBeUndefined();
        expect(taintsSec?.table?.edit?.addable).toBe(true);
        expect(taintsSec?.table?.edit?.removable).toBe(true);
        expect(taintsSec?.table?.edit?.columns).toEqual([
          { field: ['key'], control: { type: 'string' } },
          { field: ['value'], control: { type: 'string' } },
          {
            field: ['effect'],
            control: {
              type: 'enum',
              options: ['NoSchedule', 'PreferNoSchedule', 'NoExecute']
            }
          }
        ]);
        expect(valueAtPath(sample, taintsSec!.table!.edit!.path)).not.toBeUndefined();
      });

      it('asserts Node without taints emits empty addable Taints section', () => {
        const emptyNode: KubeObject = {
          metadata: { name: 'worker-empty' },
          spec: {}
        };
        const sections = ov.summarize(emptyNode, ctx);
        const taintsSec = sections.find(s => s.title === 'Taints');
        expect(taintsSec).toBeDefined();
        expect(taintsSec?.table?.lines).toEqual([]);
        expect(taintsSec?.table?.edit).toEqual({
          path: ['spec', 'taints'],
          columns: [
            { field: ['key'], control: { type: 'string' } },
            { field: ['value'], control: { type: 'string' } },
            {
              field: ['effect'],
              control: {
                type: 'enum',
                options: ['NoSchedule', 'PreferNoSchedule', 'NoExecute']
              }
            }
          ],
          addable: true,
          removable: true,
          newItem: { effect: 'NoSchedule' }
        });
      });

      it('asserts no row under Addresses, Capacity, Conditions, System Info, Images, Volumes has edit', () => {
        const sections = ov.summarize(sample, ctx);
        for (const sec of sections) {
          if (sec.title === 'Taints') continue;
          expect(sec.table?.edit).toBeUndefined();
          if (sec !== sections[0]) {
            for (const r of sec.rows) {
              expect(r.edit).toBeUndefined();
            }
          }
        }
      });

      it('asserts unset unschedulable appears when absent and is replaced when present', () => {
        const absentSample: KubeObject = { metadata: { name: 'schedulable-worker' } };
        const absentSections = ov.summarize(absentSample, ctx);
        const row = absentSections[0].rows.find(r => r.label === 'Unschedulable');
        expect(row?.value).toBe('—');
        expect(row?.edit?.unset).toBe(true);
        expect(row?.edit?.clearable).toBe(true);

        const presentSections = ov.summarize(sample, ctx);
        const presentRow = presentSections[0].rows.find(r => r.label === 'Unschedulable');
        expect(presentRow?.value).toBe('Yes');
        expect(presentRow?.edit?.unset).toBeUndefined();
      });
    });

    describe('Namespace and Event descriptors', () => {
      const nsOv = overviewFor('', 'Namespace')!;
      const eventOv = overviewFor('', 'Event')!;

      it('asserts Namespace overview has no edits on any row', () => {
        const sample: KubeObject = {
          metadata: { name: 'staging', creationTimestamp: '2026-10-31T06:00:00Z' },
          status: { phase: 'Active' }
        };
        const sections = nsOv.summarize(sample, ctx);
        for (const sec of sections) {
          expect(sec.table?.edit).toBeUndefined();
          for (const r of sec.rows) {
            expect(r.edit).toBeUndefined();
          }
        }
      });

      it('asserts Event overview has no edits on any row or table', () => {
        const sample: KubeObject = {
          metadata: { name: 'pod-ev.123', namespace: 'default' },
          type: 'Warning',
          message: 'Failed to pull image',
          reason: 'ImagePullBackOff',
          involvedObject: { kind: 'Pod', name: 'app-pod', namespace: 'default' }
        };
        const sections = eventOv.summarize(sample, ctx);
        for (const sec of sections) {
          expect(sec.table?.edit).toBeUndefined();
          for (const r of sec.rows) {
            expect(r.edit).toBeUndefined();
          }
        }
      });
    });

    it('asserts no section anywhere across all 11 kinds has both non-empty rows and a table', () => {
      const kindsWithSamples: Array<{ group: string; kind: string; sample: KubeObject }> = [
        {
          group: '',
          kind: 'PersistentVolumeClaim',
          sample: {
            metadata: { name: 'pvc-1', namespace: 'default' },
            spec: {
              volumeName: 'pv-1',
              accessModes: ['ReadWriteOnce'],
              storageClassName: 'standard',
              resources: { requests: { storage: '10Gi' } },
              selector: { matchLabels: { app: 'db' } }
            },
            status: { phase: 'Bound', conditions: [{ type: 'Resizing', status: 'True' }] }
          }
        },
        {
          group: '',
          kind: 'PersistentVolume',
          sample: {
            metadata: { name: 'pv-1' },
            spec: {
              capacity: { storage: '100Gi' },
              accessModes: ['ReadWriteMany'],
              storageClassName: 'nfs-client',
              csi: { driver: 'nfs.csi.k8s.io', volumeHandle: 'vol-1' },
              claimRef: { kind: 'PersistentVolumeClaim', name: 'pvc-1', namespace: 'default' },
              nodeAffinity: {
                required: {
                  nodeSelectorTerms: [
                    { matchExpressions: [{ key: 'zone', operator: 'In', values: ['us-east-1a'] }] }
                  ]
                }
              }
            },
            status: { phase: 'Bound' }
          }
        },
        {
          group: 'storage.k8s.io',
          kind: 'StorageClass',
          sample: {
            metadata: { name: 'gp3' },
            provisioner: 'ebs.csi.aws.com',
            parameters: { type: 'gp3' },
            allowedTopologies: [
              { matchLabelExpressions: [{ key: 'zone', values: ['us-west-2a'] }] }
            ]
          }
        },
        {
          group: '',
          kind: 'ServiceAccount',
          sample: {
            metadata: { name: 'deployer', namespace: 'default' },
            secrets: [{ name: 'sec-1' }],
            imagePullSecrets: [{ name: 'pull-1' }]
          }
        },
        {
          group: 'rbac.authorization.k8s.io',
          kind: 'Role',
          sample: {
            metadata: { name: 'editor', namespace: 'default' },
            rules: [{ apiGroups: [''], resources: ['pods'], verbs: ['get', 'list'] }]
          }
        },
        {
          group: 'rbac.authorization.k8s.io',
          kind: 'RoleBinding',
          sample: {
            metadata: { name: 'edit-binding', namespace: 'default' },
            roleRef: { kind: 'Role', name: 'editor', apiGroup: 'rbac.authorization.k8s.io' },
            subjects: [{ kind: 'ServiceAccount', name: 'deployer', namespace: 'default' }]
          }
        },
        {
          group: 'rbac.authorization.k8s.io',
          kind: 'ClusterRole',
          sample: {
            metadata: { name: 'cluster-editor' },
            rules: [{ apiGroups: [''], resources: ['nodes'], verbs: ['get'] }],
            aggregationRule: {
              clusterRoleSelectors: [{ matchLabels: { rbac: 'aggregate' } }]
            }
          }
        },
        {
          group: 'rbac.authorization.k8s.io',
          kind: 'ClusterRoleBinding',
          sample: {
            metadata: { name: 'cluster-edit-binding' },
            roleRef: {
              kind: 'ClusterRole',
              name: 'cluster-editor',
              apiGroup: 'rbac.authorization.k8s.io'
            },
            subjects: [{ kind: 'User', name: 'alice' }]
          }
        },
        {
          group: '',
          kind: 'Node',
          sample: {
            metadata: { name: 'node-1' },
            spec: {
              taints: [{ key: 'dedicated', value: 'gpu', effect: 'NoSchedule' }]
            },
            status: {
              addresses: [{ type: 'InternalIP', address: '192.168.1.1' }],
              capacity: { cpu: '4', memory: '16Gi' },
              allocatable: { cpu: '4', memory: '16Gi' },
              conditions: [{ type: 'Ready', status: 'True' }],
              images: [{ names: ['docker.io/library/nginx:latest'], sizeBytes: 50000000 }],
              volumesAttached: [{ name: 'vol-1', devicePath: '/dev/xvda' }]
            }
          }
        },
        {
          group: '',
          kind: 'Namespace',
          sample: {
            metadata: { name: 'staging' },
            status: { phase: 'Active' }
          }
        },
        {
          group: '',
          kind: 'Event',
          sample: {
            metadata: { name: 'event-1', namespace: 'default' },
            type: 'Normal',
            reason: 'Started',
            message: 'Started container',
            involvedObject: { kind: 'Pod', name: 'pod-1', namespace: 'default' }
          }
        }
      ];

      expect(kindsWithSamples).toHaveLength(11);

      for (const { group, kind, sample } of kindsWithSamples) {
        const ov = overviewFor(group, kind);
        expect(ov, `Missing overview descriptor for ${group}/${kind}`).toBeDefined();
        const sections = ov!.summarize(sample, ctx);
        expect(sections.length, `Expected sections for ${kind}`).toBeGreaterThan(0);
        for (const section of sections) {
          if (section.table) {
            expect(
              section.rows,
              `Kind "${kind}" section "${section.title ?? 'untitled'}" has both a table and non-empty rows`
            ).toEqual([]);
          }
        }
      }
    });
  });
});
