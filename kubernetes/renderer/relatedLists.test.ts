import { describe, expect, it } from 'vitest';
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';
import {
  buildEndpointRow,
  buildIngressLink,
  buildIngressRow,
  buildJobLink,
  buildJobRow,
  buildLimitRangeLink,
  buildNamedAgeRow,
  buildPodLink,
  buildPodRow,
  buildPvcLink,
  buildPvcRow,
  buildPvLink,
  buildPvRow,
  buildQuotaLink,
  buildRevisionLink,
  buildRevisionRow,
  CLUSTER_POD_COLUMNS,
  ENDPOINT_COLUMNS,
  INGRESS_COLUMNS,
  JOB_COLUMNS,
  LIMIT_RANGE_COLUMNS,
  NODE_POD_COLUMNS,
  parseRevisionNumber,
  POD_COLUMNS,
  PV_COLUMNS,
  PVC_COLUMNS,
  QUOTA_COLUMNS,
  REVISION_COLUMNS,
  relatedListsFor
} from './relatedLists';

function makeRef(overrides: Partial<KubeObjectRef> & { name: string }): KubeObjectRef {
  return {
    group: '',
    version: 'v1',
    resource: 'pods',
    ...overrides
  };
}

describe('relatedLists registry', () => {
  describe('relatedListsFor', () => {
    it('returns Revisions and Pods for Deployment with label selector', () => {
      const ref = makeRef({
        group: 'apps',
        version: 'v1',
        resource: 'deployments',
        kind: 'Deployment',
        name: 'web-deploy',
        namespace: 'prod'
      });
      const obj = {
        metadata: { name: 'web-deploy', namespace: 'prod', uid: 'dep-123' },
        spec: {
          selector: {
            matchLabels: { app: 'web', env: 'prod' }
          }
        }
      };

      const specs = relatedListsFor(ref, obj);
      expect(specs).toHaveLength(2);

      // 1. Revisions
      expect(specs[0].title).toBe('Revisions');
      expect(specs[0].key).toEqual({ group: 'apps', version: 'v1', resource: 'replicasets' });
      expect(specs[0].namespace).toBe('prod');
      expect(specs[0].labelSelector).toBe('app=web,env=prod');
      expect(specs[0].columns).toEqual(REVISION_COLUMNS);

      // Filter Revisions by deployment uid
      expect(
        specs[0].filter?.(
          {
            metadata: {
              name: 'web-deploy-rs1',
              ownerReferences: [{ kind: 'Deployment', name: 'web-deploy', uid: 'dep-123' }]
            }
          },
          makeRef({ name: 'web-deploy-rs1', namespace: 'prod', resource: 'replicasets' })
        )
      ).toBe(true);
      expect(
        specs[0].filter?.(
          {
            metadata: {
              name: 'other-rs',
              ownerReferences: [{ kind: 'Deployment', name: 'other', uid: 'other-uid' }]
            }
          },
          makeRef({ name: 'other-rs', namespace: 'prod', resource: 'replicasets' })
        )
      ).toBe(false);

      // 2. Pods
      expect(specs[1].title).toBe('Pods');
      expect(specs[1].key).toEqual({ group: '', version: 'v1', resource: 'pods' });
      expect(specs[1].namespace).toBe('prod');
      expect(specs[1].labelSelector).toBe('app=web,env=prod');
      expect(specs[1].columns).toEqual(POD_COLUMNS);

      // Pods filter: matches RS owner prefix
      expect(
        specs[1].filter?.(
          {
            metadata: {
              name: 'web-pod-1',
              ownerReferences: [{ kind: 'ReplicaSet', name: 'web-deploy-6bc7d9' }]
            }
          },
          makeRef({ name: 'web-pod-1', namespace: 'prod' })
        )
      ).toBe(true);
      expect(
        specs[1].filter?.(
          {
            metadata: {
              name: 'other-pod',
              ownerReferences: [{ kind: 'ReplicaSet', name: 'other-rs-123' }]
            }
          },
          makeRef({ name: 'other-pod', namespace: 'prod' })
        )
      ).toBe(false);
    });

    it('returns Pods for StatefulSet, DaemonSet, and ReplicaSet', () => {
      const kinds = [
        { kind: 'StatefulSet', resource: 'statefulsets', group: 'apps' },
        { kind: 'DaemonSet', resource: 'daemonsets', group: 'apps' },
        { kind: 'ReplicaSet', resource: 'replicasets', group: 'apps' }
      ] as const;
      for (const { kind, resource, group } of kinds) {
        const ref = makeRef({ group, resource, kind, name: 'my-workload', namespace: 'default' });
        const obj = {
          metadata: { name: 'my-workload', uid: `${kind}-uid` },
          spec: { selector: { matchLabels: { app: 'foo' } } }
        };
        const specs = relatedListsFor(ref, obj);
        expect(specs).toHaveLength(1);
        expect(specs[0].title).toBe('Pods');
        expect(specs[0].key).toEqual({ group: '', version: 'v1', resource: 'pods' });
        expect(specs[0].namespace).toBe('default');
        expect(specs[0].labelSelector).toBe('app=foo');
        expect(specs[0].columns).toEqual(POD_COLUMNS);

        expect(
          specs[0].filter?.(
            {
              metadata: {
                name: 'pod-1',
                ownerReferences: [{ kind, name: 'my-workload', uid: `${kind}-uid` }]
              }
            },
            makeRef({ name: 'pod-1', namespace: 'default' })
          )
        ).toBe(true);
      }
    });

    it('returns Pods for Job matching ownerReferences or job-name label', () => {
      const ref = makeRef({
        group: 'batch',
        resource: 'jobs',
        kind: 'Job',
        name: 'batch-job',
        namespace: 'jobs'
      });
      const obj = {
        metadata: { name: 'batch-job', uid: 'job-uid' },
        spec: { selector: { matchLabels: { 'controller-uid': 'job-uid' } } }
      };
      const specs = relatedListsFor(ref, obj);
      expect(specs).toHaveLength(1);
      expect(specs[0].title).toBe('Pods');

      expect(
        specs[0].filter?.(
          {
            metadata: {
              name: 'batch-job-xyz',
              labels: { 'job-name': 'batch-job' }
            }
          },
          makeRef({ name: 'batch-job-xyz', namespace: 'jobs' })
        )
      ).toBe(true);
    });

    it('returns Jobs for CronJob owned by its uid', () => {
      const ref = makeRef({
        group: 'batch',
        resource: 'cronjobs',
        kind: 'CronJob',
        name: 'nightly',
        namespace: 'ops'
      });
      const obj = { metadata: { name: 'nightly', uid: 'cj-999' } };
      const specs = relatedListsFor(ref, obj);
      expect(specs).toHaveLength(1);
      expect(specs[0].title).toBe('Jobs');
      expect(specs[0].key).toEqual({ group: 'batch', version: 'v1', resource: 'jobs' });
      expect(specs[0].namespace).toBe('ops');
      expect(specs[0].columns).toEqual(JOB_COLUMNS);

      expect(
        specs[0].filter?.(
          {
            metadata: {
              name: 'nightly-1234',
              ownerReferences: [{ kind: 'CronJob', name: 'nightly', uid: 'cj-999' }]
            }
          },
          makeRef({ name: 'nightly-1234', namespace: 'ops', resource: 'jobs', group: 'batch' })
        )
      ).toBe(true);
      expect(
        specs[0].filter?.(
          {
            metadata: {
              name: 'daily-5678',
              ownerReferences: [{ kind: 'CronJob', name: 'daily', uid: 'cj-888' }]
            }
          },
          makeRef({ name: 'daily-5678', namespace: 'ops', resource: 'jobs', group: 'batch' })
        )
      ).toBe(false);
    });

    it('returns Pods for Node with fieldSelector spec.nodeName', () => {
      const ref = makeRef({ resource: 'nodes', kind: 'Node', name: 'worker-1' });
      const specs = relatedListsFor(ref, {});
      expect(specs).toHaveLength(1);
      expect(specs[0].title).toBe('Pods');
      expect(specs[0].key).toEqual({ group: '', version: 'v1', resource: 'pods' });
      expect(specs[0].namespace).toBeUndefined(); // cluster-wide
      expect(specs[0].fieldSelector).toBe('spec.nodeName=worker-1');
      expect(specs[0].columns).toEqual(NODE_POD_COLUMNS);

      expect(
        specs[0].filter?.(
          { spec: { nodeName: 'worker-1' } },
          makeRef({ name: 'pod-1', namespace: 'default' })
        )
      ).toBe(true);
      expect(
        specs[0].filter?.(
          { spec: { nodeName: 'worker-2' } },
          makeRef({ name: 'pod-2', namespace: 'default' })
        )
      ).toBe(false);
    });

    it('returns Endpoints and Matching Pods for Service', () => {
      const ref = makeRef({
        resource: 'services',
        kind: 'Service',
        name: 'api-svc',
        namespace: 'prod'
      });
      const objWithSel = {
        metadata: { name: 'api-svc' },
        spec: { selector: { app: 'api' } }
      };

      const specs = relatedListsFor(ref, objWithSel);
      expect(specs).toHaveLength(2);
      expect(specs[0].title).toBe('Endpoints');
      expect(specs[0].key).toEqual({ group: '', version: 'v1', resource: 'endpoints' });
      expect(specs[0].fieldSelector).toBe('metadata.name=api-svc');
      expect(specs[0].columns).toEqual(ENDPOINT_COLUMNS);

      expect(specs[1].title).toBe('Matching Pods');
      expect(specs[1].key).toEqual({ group: '', version: 'v1', resource: 'pods' });
      expect(specs[1].labelSelector).toBe('app=api');
      expect(specs[1].columns).toEqual(POD_COLUMNS);

      // Without selector: returns only Endpoints
      const objNoSel = { metadata: { name: 'api-svc' }, spec: {} };
      const specsNoSel = relatedListsFor(ref, objNoSel);
      expect(specsNoSel).toHaveLength(1);
      expect(specsNoSel[0].title).toBe('Endpoints');
    });

    it('returns Pods mounting PVC for PersistentVolumeClaim', () => {
      const ref = makeRef({
        resource: 'persistentvolumeclaims',
        kind: 'PersistentVolumeClaim',
        name: 'data-pvc',
        namespace: 'data'
      });
      const specs = relatedListsFor(ref, {});
      expect(specs).toHaveLength(1);
      expect(specs[0].title).toBe('Pods');
      expect(specs[0].key).toEqual({ group: '', version: 'v1', resource: 'pods' });
      expect(specs[0].namespace).toBe('data');
      expect(specs[0].columns).toEqual(POD_COLUMNS);

      expect(
        specs[0].filter?.(
          {
            spec: {
              volumes: [{ name: 'v1', persistentVolumeClaim: { claimName: 'data-pvc' } }]
            }
          },
          makeRef({ name: 'db-0', namespace: 'data' })
        )
      ).toBe(true);
      expect(
        specs[0].filter?.(
          {
            spec: {
              volumes: [{ name: 'v1', persistentVolumeClaim: { claimName: 'other-pvc' } }]
            }
          },
          makeRef({ name: 'other-0', namespace: 'data' })
        )
      ).toBe(false);
    });

    it('returns PVs and PVCs for StorageClass', () => {
      const ref = makeRef({
        group: 'storage.k8s.io',
        resource: 'storageclasses',
        kind: 'StorageClass',
        name: 'fast-ssd'
      });
      const specs = relatedListsFor(ref, {});
      expect(specs).toHaveLength(2);

      expect(specs[0].title).toBe('Persistent Volumes');
      expect(specs[0].key).toEqual({ group: '', version: 'v1', resource: 'persistentvolumes' });
      expect(specs[0].namespace).toBeUndefined();
      expect(specs[0].columns).toEqual(PV_COLUMNS);
      expect(
        specs[0].filter?.(
          { spec: { storageClassName: 'fast-ssd' } },
          makeRef({ name: 'pv-1', resource: 'persistentvolumes' })
        )
      ).toBe(true);

      expect(specs[1].title).toBe('Persistent Volume Claims');
      expect(specs[1].key).toEqual({
        group: '',
        version: 'v1',
        resource: 'persistentvolumeclaims'
      });
      expect(specs[1].namespace).toBeUndefined();
      expect(specs[1].columns).toEqual(PVC_COLUMNS);
      expect(
        specs[1].filter?.(
          { spec: { storageClassName: 'fast-ssd' } },
          makeRef({ name: 'pvc-1', namespace: 'default', resource: 'persistentvolumeclaims' })
        )
      ).toBe(true);
    });

    it('returns Resource Quotas, Limit Ranges, and Pods for Namespace', () => {
      const ref = makeRef({ resource: 'namespaces', kind: 'Namespace', name: 'tenant-a' });
      const specs = relatedListsFor(ref, {});
      expect(specs).toHaveLength(3);

      expect(specs[0].title).toBe('Resource Quotas');
      expect(specs[0].key).toEqual({ group: '', version: 'v1', resource: 'resourcequotas' });
      expect(specs[0].namespace).toBe('tenant-a');
      expect(specs[0].columns).toEqual(QUOTA_COLUMNS);

      expect(specs[1].title).toBe('Limit Ranges');
      expect(specs[1].key).toEqual({ group: '', version: 'v1', resource: 'limitranges' });
      expect(specs[1].namespace).toBe('tenant-a');
      expect(specs[1].columns).toEqual(LIMIT_RANGE_COLUMNS);

      expect(specs[2].title).toBe('Pods');
      expect(specs[2].key).toEqual({ group: '', version: 'v1', resource: 'pods' });
      expect(specs[2].namespace).toBe('tenant-a');
      expect(specs[2].columns).toEqual(POD_COLUMNS);
    });

    it('returns Ingresses for IngressClass', () => {
      const ref = makeRef({
        group: 'networking.k8s.io',
        resource: 'ingressclasses',
        kind: 'IngressClass',
        name: 'nginx'
      });
      const specs = relatedListsFor(ref, {});
      expect(specs).toHaveLength(1);
      expect(specs[0].title).toBe('Ingresses');
      expect(specs[0].key).toEqual({
        group: 'networking.k8s.io',
        version: 'v1',
        resource: 'ingresses'
      });
      expect(specs[0].columns).toEqual(INGRESS_COLUMNS);

      expect(
        specs[0].filter?.(
          { spec: { ingressClassName: 'nginx' } },
          makeRef({
            name: 'ing-1',
            namespace: 'default',
            resource: 'ingresses',
            group: 'networking.k8s.io'
          })
        )
      ).toBe(true);
      expect(
        specs[0].filter?.(
          { metadata: { annotations: { 'kubernetes.io/ingress.class': 'nginx' } } },
          makeRef({
            name: 'ing-2',
            namespace: 'default',
            resource: 'ingresses',
            group: 'networking.k8s.io'
          })
        )
      ).toBe(true);
      expect(
        specs[0].filter?.(
          { spec: { ingressClassName: 'traefik' } },
          makeRef({
            name: 'ing-3',
            namespace: 'default',
            resource: 'ingresses',
            group: 'networking.k8s.io'
          })
        )
      ).toBe(false);
    });

    it('returns Matching Pods for NetworkPolicy and PodDisruptionBudget', () => {
      const npRef = makeRef({
        group: 'networking.k8s.io',
        resource: 'networkpolicies',
        kind: 'NetworkPolicy',
        name: 'np-allow',
        namespace: 'apps'
      });
      const npObj = {
        spec: { podSelector: { matchLabels: { role: 'frontend' } } }
      };
      const npSpecs = relatedListsFor(npRef, npObj);
      expect(npSpecs).toHaveLength(1);
      expect(npSpecs[0].title).toBe('Matching Pods');
      expect(npSpecs[0].labelSelector).toBe('role=frontend');

      const pdbRef = makeRef({
        group: 'policy',
        resource: 'poddisruptionbudgets',
        kind: 'PodDisruptionBudget',
        name: 'pdb',
        namespace: 'apps'
      });
      const pdbObj = {
        spec: { selector: { matchLabels: { app: 'web' } } }
      };
      const pdbSpecs = relatedListsFor(pdbRef, pdbObj);
      expect(pdbSpecs).toHaveLength(1);
      expect(pdbSpecs[0].title).toBe('Matching Pods');
      expect(pdbSpecs[0].labelSelector).toBe('app=web');
    });

    it('returns Pods for PriorityClass and RuntimeClass across cluster', () => {
      const pcRef = makeRef({
        group: 'scheduling.k8s.io',
        resource: 'priorityclasses',
        kind: 'PriorityClass',
        name: 'high-priority'
      });
      const pcSpecs = relatedListsFor(pcRef, {});
      expect(pcSpecs).toHaveLength(1);
      expect(pcSpecs[0].columns).toEqual(CLUSTER_POD_COLUMNS);
      expect(
        pcSpecs[0].filter?.(
          { spec: { priorityClassName: 'high-priority' } },
          makeRef({ name: 'p1', namespace: 'prod' })
        )
      ).toBe(true);

      const rcRef = makeRef({
        group: 'node.k8s.io',
        resource: 'runtimeclasses',
        kind: 'RuntimeClass',
        name: 'gvisor'
      });
      const rcSpecs = relatedListsFor(rcRef, {});
      expect(rcSpecs).toHaveLength(1);
      expect(rcSpecs[0].columns).toEqual(CLUSTER_POD_COLUMNS);
      expect(
        rcSpecs[0].filter?.(
          { spec: { runtimeClassName: 'gvisor' } },
          makeRef({ name: 'p2', namespace: 'prod' })
        )
      ).toBe(true);
    });

    it('returns empty array for kinds without related lists', () => {
      expect(
        relatedListsFor(
          makeRef({
            resource: 'configmaps',
            kind: 'ConfigMap',
            name: 'cm-1',
            namespace: 'default'
          }),
          {}
        )
      ).toEqual([]);
      expect(
        relatedListsFor(
          makeRef({ resource: 'secrets', kind: 'Secret', name: 'sec-1', namespace: 'default' }),
          {}
        )
      ).toEqual([]);
      expect(
        relatedListsFor(
          makeRef({
            resource: 'serviceaccounts',
            kind: 'ServiceAccount',
            name: 'sa-1',
            namespace: 'default'
          }),
          {}
        )
      ).toEqual([]);
      expect(
        relatedListsFor(
          makeRef({ resource: 'events', kind: 'Event', name: 'ev-1', namespace: 'default' }),
          {}
        )
      ).toEqual([]);
    });
  });

  describe('row and link builders', () => {
    it('builds Pod rows and links', () => {
      const podObj = {
        metadata: {
          name: 'web-pod',
          namespace: 'default',
          creationTimestamp: '2026-11-01T12:00:00Z'
        },
        spec: { nodeName: 'node-alpha' },
        status: {
          phase: 'Running',
          containerStatuses: [{ ready: true, restartCount: 2 }]
        }
      };
      const podRef = makeRef({
        kind: 'Pod',
        name: 'web-pod',
        namespace: 'default'
      });

      const row = buildPodRow(podObj, podRef);
      expect(row).toEqual({
        Name: 'web-pod',
        Namespace: 'default',
        Ready: '1/1',
        Status: 'Running',
        Restarts: 2,
        Node: 'node-alpha',
        Age: '2026-11-01T12:00:00Z'
      });

      expect(buildPodLink(podObj, podRef, 'Name')).toEqual({
        kind: 'Pod',
        name: 'web-pod',
        namespace: 'default',
        ref: podRef
      });
      expect(buildPodLink(podObj, podRef, 'Namespace')).toEqual({
        kind: 'Namespace',
        name: 'default'
      });
      expect(buildPodLink(podObj, podRef, 'Node')).toEqual({
        kind: 'Node',
        name: 'node-alpha'
      });
    });

    it('builds Revision rows and sorts newest revision first', () => {
      const rs1 = {
        metadata: {
          name: 'web-rs-1',
          annotations: { 'deployment.kubernetes.io/revision': '1' },
          creationTimestamp: '2026-11-01T10:00:00Z'
        },
        spec: {
          replicas: 3,
          template: { spec: { containers: [{ image: 'nginx:1.20' }] } }
        },
        status: { readyReplicas: 3 }
      };
      const rs2 = {
        metadata: {
          name: 'web-rs-2',
          annotations: { 'deployment.kubernetes.io/revision': '2' },
          creationTimestamp: '2026-11-01T11:00:00Z'
        },
        spec: {
          replicas: 5,
          template: { spec: { containers: [{ image: 'nginx:1.21' }, { image: 'sidecar:1.0' }] } }
        },
        status: { readyReplicas: 4 }
      };

      const row1 = buildRevisionRow(
        rs1,
        makeRef({ name: 'web-rs-1', namespace: 'default', resource: 'replicasets' })
      );
      expect(row1).toEqual({
        Revision: 1,
        Name: 'web-rs-1',
        Ready: '3/3',
        Images: 'nginx:1.20',
        Age: '2026-11-01T10:00:00Z'
      });

      const row2 = buildRevisionRow(
        rs2,
        makeRef({ name: 'web-rs-2', namespace: 'default', resource: 'replicasets' })
      );
      expect(row2.Images).toBe('nginx:1.21, sidecar:1.0');
      expect(row2.Revision).toBe(2);

      expect(parseRevisionNumber(rs2)).toBe(2);
      expect(parseRevisionNumber(rs1)).toBe(1);

      // Descending sort
      const sorted = [rs1, rs2].sort((a, b) => parseRevisionNumber(b) - parseRevisionNumber(a));
      expect(sorted[0]).toBe(rs2);
      expect(sorted[1]).toBe(rs1);

      expect(
        buildRevisionLink(
          rs1,
          makeRef({ name: 'web-rs-1', namespace: 'default', resource: 'replicasets' }),
          'Name'
        )
      ).toEqual({
        kind: 'ReplicaSet',
        name: 'web-rs-1',
        namespace: 'default',
        ref: {
          group: '',
          version: 'v1',
          resource: 'replicasets',
          name: 'web-rs-1',
          namespace: 'default'
        }
      });
    });

    it('builds Job rows and links', () => {
      const jobObj = {
        metadata: { name: 'batch-run', creationTimestamp: '2026-11-01T10:00:00Z' },
        spec: { completions: 3 },
        status: { succeeded: 3 }
      };
      const jobRef = makeRef({
        group: 'batch',
        resource: 'jobs',
        kind: 'Job',
        name: 'batch-run',
        namespace: 'default'
      });

      const row = buildJobRow(jobObj, jobRef);
      expect(row).toEqual({
        Name: 'batch-run',
        Completions: '3/3',
        Status: 'Complete',
        Age: '2026-11-01T10:00:00Z'
      });

      expect(buildJobLink(jobObj, jobRef, 'Name')).toEqual({
        kind: 'Job',
        name: 'batch-run',
        namespace: 'default',
        ref: jobRef
      });
    });

    it('builds Endpoint rows from subsets', () => {
      const epObj = {
        metadata: { name: 'svc-ep' },
        subsets: [
          {
            addresses: [{ ip: '10.0.0.1' }, { ip: '10.0.0.2' }],
            ports: [
              { port: 80, protocol: 'TCP' },
              { port: 443, protocol: 'TCP' }
            ]
          }
        ]
      };
      const row = buildEndpointRow(
        epObj,
        makeRef({ resource: 'endpoints', name: 'svc-ep', namespace: 'default' })
      );
      expect(row).toEqual({
        Name: 'svc-ep',
        Endpoints: '10.0.0.1, 10.0.0.2',
        Ports: '80/TCP, 443/TCP'
      });
    });

    it('builds PV and PVC rows and links', () => {
      const pvObj = {
        metadata: { name: 'pv-01', creationTimestamp: '2026-11-01T10:00:00Z' },
        spec: {
          capacity: { storage: '10Gi' },
          accessModes: ['ReadWriteOnce'],
          reclaimPolicy: 'Retain',
          claimRef: { name: 'my-pvc', namespace: 'default' }
        },
        status: { phase: 'Bound' }
      };
      const pvRef = makeRef({ resource: 'persistentvolumes', name: 'pv-01' });
      const pvRow = buildPvRow(pvObj, pvRef);
      expect(pvRow).toEqual({
        Name: 'pv-01',
        Capacity: '10Gi',
        'Access Modes': 'ReadWriteOnce',
        'Reclaim Policy': 'Retain',
        Status: 'Bound',
        Claim: 'my-pvc',
        Age: '2026-11-01T10:00:00Z'
      });

      expect(buildPvLink(pvObj, pvRef, 'Claim')).toEqual({
        kind: 'PersistentVolumeClaim',
        name: 'my-pvc',
        namespace: 'default'
      });

      const pvcObj = {
        metadata: {
          name: 'my-pvc',
          namespace: 'default',
          creationTimestamp: '2026-11-01T10:00:00Z'
        },
        status: { phase: 'Bound', capacity: { storage: '10Gi' } }
      };
      const pvcRef = makeRef({
        resource: 'persistentvolumeclaims',
        name: 'my-pvc',
        namespace: 'default'
      });
      const pvcRow = buildPvcRow(pvcObj, pvcRef);
      expect(pvcRow).toEqual({
        Name: 'my-pvc',
        Namespace: 'default',
        Status: 'Bound',
        Capacity: '10Gi',
        Age: '2026-11-01T10:00:00Z'
      });
      expect(buildPvcLink(pvcObj, pvcRef, 'Name')).toEqual({
        kind: 'PersistentVolumeClaim',
        name: 'my-pvc',
        namespace: 'default',
        ref: pvcRef
      });
    });

    it('builds ResourceQuota, LimitRange, and Ingress rows and links', () => {
      const quotaObj = {
        metadata: {
          name: 'compute-quota',
          namespace: 'tenant',
          creationTimestamp: '2026-11-01T10:00:00Z'
        }
      };
      const quotaRef = makeRef({
        resource: 'resourcequotas',
        name: 'compute-quota',
        namespace: 'tenant'
      });
      const quotaRow = buildNamedAgeRow(quotaObj, quotaRef);
      expect(quotaRow).toEqual({
        Name: 'compute-quota',
        Age: '2026-11-01T10:00:00Z'
      });
      expect(buildQuotaLink(quotaObj, quotaRef, 'Name')).toEqual({
        kind: 'ResourceQuota',
        name: 'compute-quota',
        namespace: 'tenant',
        ref: quotaRef
      });

      const limitRef = makeRef({ resource: 'limitranges', name: 'limits', namespace: 'tenant' });
      expect(buildLimitRangeLink(quotaObj, limitRef, 'Name')).toEqual({
        kind: 'LimitRange',
        name: 'limits',
        namespace: 'tenant',
        ref: limitRef
      });

      const ingObj = {
        metadata: {
          name: 'app-ing',
          namespace: 'apps',
          creationTimestamp: '2026-11-01T10:00:00Z'
        },
        spec: {
          rules: [{ host: 'api.example.com' }, { host: 'app.example.com' }]
        }
      };
      const ingRef = makeRef({
        group: 'networking.k8s.io',
        resource: 'ingresses',
        kind: 'Ingress',
        name: 'app-ing',
        namespace: 'apps'
      });
      const ingRow = buildIngressRow(ingObj, ingRef);
      expect(ingRow).toEqual({
        Name: 'app-ing',
        Namespace: 'apps',
        Rules: 'api.example.com, app.example.com',
        Age: '2026-11-01T10:00:00Z'
      });
      expect(buildIngressLink(ingObj, ingRef, 'Name')).toEqual({
        kind: 'Ingress',
        name: 'app-ing',
        namespace: 'apps',
        ref: ingRef
      });
    });
  });
});
