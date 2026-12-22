import { describe, it, expect } from 'vitest';
import type { KubeTableResult } from '@ext/kubernetes/shared/types';
import { summarizeCluster } from './overview';

function table(
  kind: string,
  columns: string[],
  rows: Array<Array<string | number>>
): KubeTableResult {
  return {
    resource: {
      group: '',
      version: 'v1',
      resource: kind.toLowerCase(),
      kind,
      singular: kind,
      namespaced: true,
      verbs: [],
      shortNames: []
    },
    columns: columns.map(name => ({ name, type: 'string', priority: 0 })),
    rows,
    refs: rows.map(r => ({
      group: '',
      version: 'v1',
      resource: kind.toLowerCase(),
      kind,
      name: String(r[0]),
      namespace: 'payments'
    }))
  };
}

describe('summarizeCluster', () => {
  it('counts nodes, pods, deployments and namespaces, and says what needs attention', () => {
    const summary = summarizeCluster({
      nodes: table(
        'Node',
        ['Name', 'Status'],
        [
          ['n1', 'Ready'],
          ['n2', 'Ready'],
          ['n3', 'NotReady']
        ]
      ),
      pods: table(
        'Pod',
        ['Name', 'Ready', 'Status', 'Restarts'],
        [
          ['ok', '1/1', 'Running', 0],
          ['half', '1/2', 'Running', 0],
          ['crash', '0/1', 'CrashLoopBackOff', 14],
          ['job', '0/1', 'Completed', 0],
          ['wait', '0/1', 'Pending', 0]
        ]
      ),
      deployments: table(
        'Deployment',
        ['Name', 'Ready'],
        [
          ['api', '3/3'],
          ['worker', '0/2']
        ]
      ),
      namespaces: table('Namespace', ['Name'], [['a'], ['b']]),
      events: table(
        'Event',
        ['Type', 'Reason'],
        [
          ['Warning', 'BackOff'],
          ['Normal', 'Pulled'],
          ['Warning', 'Unhealthy']
        ]
      )
    });
    expect(summary.nodes).toEqual({ ready: 2, total: 3 });
    expect(summary.pods).toEqual({ running: 2, total: 5, notReady: 3 });
    expect(summary.deployments).toEqual({ available: 1, total: 2 });
    expect(summary.namespaces).toBe(2);
    expect(summary.warnings).toBe(2);
    expect(summary.attention.map(a => `${a.kind}:${a.ref.name}:${a.reason}:${a.severity}`)).toEqual(
      [
        'Node:n3:NotReady:error',
        'Pod:crash:CrashLoopBackOff:error',
        'Deployment:worker:0/2 ready:error',
        'Pod:half:Not ready 1/2:warning',
        'Pod:wait:Pending:warning'
      ]
    );
  });

  it('does not count a finished job as a problem', () => {
    const summary = summarizeCluster({
      pods: table(
        'Pod',
        ['Name', 'Ready', 'Status'],
        [
          ['done', '0/1', 'Completed'],
          ['also', '0/1', 'Succeeded']
        ]
      )
    });
    expect(summary.attention).toEqual([]);
    expect(summary.pods).toEqual({ running: 0, total: 2, notReady: 0 });
  });

  it('works with only what the account may list', () => {
    const summary = summarizeCluster({
      pods: table('Pod', ['Name', 'Ready', 'Status'], [['p', '1/1', 'Running']])
    });
    expect(summary.nodes).toBeUndefined();
    expect(summary.warnings).toBeUndefined();
    expect(summary.pods).toEqual({ running: 1, total: 1, notReady: 0 });
  });

  it('caps what it lists', () => {
    const rows = Array.from(
      { length: 60 },
      (_, i) => [`p${i}`, '0/1', 'Pending'] as Array<string | number>
    );
    expect(
      summarizeCluster({ pods: table('Pod', ['Name', 'Ready', 'Status'], rows) }).attention
    ).toHaveLength(25);
  });

  describe('cluster overview additions with objects', () => {
    const cpNode = {
      metadata: {
        name: 'master-1',
        labels: { 'node-role.kubernetes.io/control-plane': '' },
        creationTimestamp: '2026-01-01T00:00:00Z'
      },
      status: {
        capacity: { cpu: '4', memory: '16Gi', pods: '110' },
        allocatable: { cpu: '3800m', memory: '15Gi', pods: '100' },
        nodeInfo: { kubeletVersion: 'v1.30.1' }
      }
    };

    const workerNode1 = {
      metadata: {
        name: 'worker-1',
        labels: { 'kubernetes.io/hostname': 'worker-1' },
        creationTimestamp: '2026-01-02T00:00:00Z'
      },
      status: {
        capacity: { cpu: '8000m', memory: '32768Mi', pods: '110' },
        allocatable: { cpu: '7600m', memory: '30Gi', pods: '100' },
        nodeInfo: { kubeletVersion: 'v1.30.1' }
      }
    };

    const workerNode2 = {
      metadata: {
        name: 'worker-2',
        labels: { 'kubernetes.io/hostname': 'worker-2' },
        creationTimestamp: '2026-01-03T00:00:00Z'
      },
      status: {
        capacity: { cpu: '8', memory: '32Gi', pods: '110' },
        allocatable: { cpu: '7600m', memory: '30Gi', pods: '100' },
        nodeInfo: { kubeletVersion: 'v1.30.1' }
      }
    };

    const nodesTable: KubeTableResult = {
      ...table(
        'Node',
        ['Name', 'Status', 'Roles'],
        [
          ['master-1', 'Ready', 'control-plane'],
          ['worker-1', 'Ready', 'worker'],
          ['worker-2', 'Ready', 'worker']
        ]
      ),
      objects: [cpNode, workerNode1, workerNode2]
    };

    const pod1 = {
      metadata: { name: 'api-1', namespace: 'default' },
      spec: {
        nodeName: 'worker-1',
        containers: [
          {
            name: 'c1',
            resources: {
              requests: { cpu: '500m', memory: '512Mi' },
              limits: { cpu: '1000m', memory: '1Gi' }
            }
          }
        ]
      },
      status: { phase: 'Running' }
    };

    const pod2 = {
      metadata: { name: 'db-1', namespace: 'db' },
      spec: {
        nodeName: 'worker-2',
        containers: [
          {
            name: 'c2',
            resources: {
              requests: { cpu: '1', memory: '2Gi' },
              limits: { cpu: '2', memory: '4Gi' }
            }
          }
        ]
      },
      status: { phase: 'Running' }
    };

    const pendingPod = {
      metadata: { name: 'queue-1', namespace: 'default' },
      spec: {
        nodeName: 'worker-1',
        containers: [
          {
            name: 'c3',
            resources: {
              requests: { cpu: '250m', memory: '256Mi' },
              limits: { cpu: '500m', memory: '512Mi' }
            }
          }
        ]
      },
      status: { phase: 'Pending' }
    };

    const podsTable: KubeTableResult = {
      ...table(
        'Pod',
        ['Name', 'Ready', 'Status', 'Node'],
        [
          ['api-1', '1/1', 'Running', 'worker-1'],
          ['db-1', '1/1', 'Running', 'worker-2'],
          ['queue-1', '0/1', 'Pending', 'worker-1']
        ]
      ),
      objects: [pod1, pod2, pendingPod]
    };

    it('sums capacity and allocatable over all nodes, and requests/limits over running & pending pods', () => {
      const summary = summarizeCluster({ nodes: nodesTable, pods: podsTable });
      expect(summary.nodes?.capacityCpu).toBe(4000 + 8000 + 8000);
      expect(summary.nodes?.allocatableCpu).toBe(3800 + 7600 + 7600);
      expect(summary.nodes?.allocatablePods).toBe(300);

      // Requests: 500m + 1000m + 250m = 1750m
      expect(summary.pods?.requestsCpu).toBe(1750);
      // Limits: 1000m + 2000m + 500m = 3500m
      expect(summary.pods?.limitsCpu).toBe(3500);

      // Phase counts
      expect(summary.pods?.running).toBe(2);
      expect(summary.pods?.pending).toBe(1);
      expect(summary.pods?.scheduled).toBe(3);
    });

    it('filters by control-plane role', () => {
      const summary = summarizeCluster(
        { nodes: nodesTable, pods: podsTable },
        { nodeFilter: 'control-plane' }
      );
      expect(summary.nodes?.list?.map(r => r.Name)).toEqual(['master-1']);
      expect(summary.nodes?.capacityCpu).toBe(4000);
      expect(summary.nodes?.allocatableCpu).toBe(3800);
      // Pods on master-1: none
      expect(summary.pods?.requestsCpu).toBe(0);
      expect(summary.pods?.scheduled).toBe(0);
    });

    it('filters by worker role', () => {
      const summary = summarizeCluster(
        { nodes: nodesTable, pods: podsTable },
        { nodeFilter: 'worker' }
      );
      expect(summary.nodes?.list?.map(r => r.Name)).toEqual(['worker-1', 'worker-2']);
      expect(summary.nodes?.capacityCpu).toBe(16000);
      expect(summary.nodes?.allocatableCpu).toBe(15200);
      expect(summary.pods?.requestsCpu).toBe(1750);
    });

    it('filters by specific node name', () => {
      const summary = summarizeCluster(
        { nodes: nodesTable, pods: podsTable },
        { nodeFilter: 'worker-1' }
      );
      expect(summary.nodes?.list?.map(r => r.Name)).toEqual(['worker-1']);
      expect(summary.nodes?.capacityCpu).toBe(8000);
      expect(summary.nodes?.allocatableCpu).toBe(7600);
      // Pods on worker-1: api-1 (500m) + queue-1 (250m) = 750m
      expect(summary.pods?.requestsCpu).toBe(750);
      expect(summary.pods?.limitsCpu).toBe(1500);
    });

    it('marks hasMore when remaining > 0 (the >= N case)', () => {
      const pagedPodsTable: KubeTableResult = {
        ...podsTable,
        remaining: 42
      };
      const summary = summarizeCluster({ nodes: nodesTable, pods: pagedPodsTable });
      expect(summary.pods?.hasMore).toBe(true);
    });

    it('computes top consumers when pod metrics are provided', () => {
      const podMetrics = new Map([
        [
          'default/api-1',
          { name: 'api-1', namespace: 'default', cpuMilli: 400, memoryBytes: 250_000_000 }
        ],
        ['db/db-1', { name: 'db-1', namespace: 'db', cpuMilli: 800, memoryBytes: 800_000_000 }]
      ]);

      const summary = summarizeCluster({ nodes: nodesTable, pods: podsTable }, { podMetrics });

      expect(summary.topConsumers?.podsByCpu.map(p => p.row.Name)).toEqual(['db-1', 'api-1']);
      expect(summary.topConsumers?.podsByMemory.map(p => p.row.Name)).toEqual(['db-1', 'api-1']);
      expect(summary.topConsumers?.namespacesByCpu.map(n => n.row.Namespace)).toEqual([
        'db',
        'default'
      ]);
    });

    it('summarizes statefulsets, daemonsets, jobs, pvcs and warnings feed', () => {
      const stsTable: KubeTableResult = {
        ...table('StatefulSet', ['Name', 'Ready'], [['db-cluster', '2/2']]),
        objects: [{ status: { readyReplicas: 2, replicas: 2 } }]
      };
      const dsTable: KubeTableResult = {
        ...table('DaemonSet', ['Name', 'Ready', 'Desired'], [['fluentd', 3, 3]]),
        objects: [{ status: { numberReady: 3, desiredNumberScheduled: 3 } }]
      };
      const jobsTable: KubeTableResult = {
        ...table(
          'Job',
          ['Name', 'Completions'],
          [
            ['migration', '1/1'],
            ['failing-job', '0/1']
          ]
        ),
        objects: [{ status: { failed: 0 } }, { status: { failed: 1 } }]
      };
      const pvcTable: KubeTableResult = {
        ...table(
          'PersistentVolumeClaim',
          ['Name', 'Status'],
          [
            ['data-pvc', 'Bound'],
            ['temp-pvc', 'Pending']
          ]
        ),
        objects: [{ status: { phase: 'Bound' } }, { status: { phase: 'Pending' } }]
      };
      const eventsTable: KubeTableResult = {
        ...table(
          'Event',
          ['Type', 'Reason', 'Message'],
          [
            ['Warning', 'FailedScheduling', '0/3 nodes available'],
            ['Normal', 'Scheduled', 'Successfully assigned']
          ]
        ),
        objects: [
          {
            involvedObject: { kind: 'Pod', name: 'queue-1', namespace: 'default' },
            reason: 'FailedScheduling',
            message: '0/3 nodes available',
            count: 5,
            lastTimestamp: '2026-01-01T01:00:00Z'
          }
        ]
      };

      const summary = summarizeCluster({
        statefulsets: stsTable,
        daemonsets: dsTable,
        jobs: jobsTable,
        persistentvolumeclaims: pvcTable,
        events: eventsTable
      });

      expect(summary.statefulsets).toEqual({ ready: 1, total: 1 });
      expect(summary.daemonsets).toEqual({ ready: 1, total: 1 });
      expect(summary.jobs).toEqual({ failed: 1, total: 2 });
      expect(summary.persistentvolumeclaims).toEqual({ bound: 1, total: 2 });
      expect(summary.warningsFeed).toHaveLength(1);
      expect(summary.warningsFeed?.[0].row).toMatchObject({
        Object: 'queue-1',
        Reason: 'FailedScheduling',
        Count: 5
      });
    });
  });
});
