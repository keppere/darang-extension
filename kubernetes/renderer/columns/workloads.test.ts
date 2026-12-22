import { describe, expect, it } from 'vitest';
import { columnsFor } from './index';
import { WORKLOAD_COLUMNS } from './workloads';
import type { ColumnContext, KubeObject } from './types';

const ctx: ColumnContext = { now: new Date('2026-10-31T12:00:00Z').getTime() };

describe('WORKLOAD_COLUMNS registration', () => {
  it('registers all 7 workload kinds in columnsFor', () => {
    expect(columnsFor('', 'pods')).toBeDefined();
    expect(columnsFor('apps', 'deployments')).toBeDefined();
    expect(columnsFor('apps', 'statefulsets')).toBeDefined();
    expect(columnsFor('apps', 'daemonsets')).toBeDefined();
    expect(columnsFor('apps', 'replicasets')).toBeDefined();
    expect(columnsFor('batch', 'jobs')).toBeDefined();
    expect(columnsFor('batch', 'cronjobs')).toBeDefined();
  });
});

describe('Pod columns', () => {
  const spec = WORKLOAD_COLUMNS.find(c => c.group === '' && c.resource === 'pods')!;

  it("has benPocket's headers in benPocket's order, except Status, which sits next to Name", () => {
    const headers = spec.columns.map(c => c.header);
    expect(headers).toEqual([
      'Name',
      'Status',
      'Namespace',
      'CPU',
      'Memory',
      'Container',
      'Restarts',
      'Controlled By',
      'Node',
      'QoS',
      'Age'
    ]);
    // Removing the deliberate move gives benPocket's order exactly.
    const withoutStatus = headers.filter(h => h !== 'Status');
    expect(withoutStatus).toEqual([
      'Name',
      'Namespace',
      'CPU',
      'Memory',
      'Container',
      'Restarts',
      'Controlled By',
      'Node',
      'QoS',
      'Age'
    ]);
  });

  it('keeps Status in view in a 900 px window: it is one of the first three columns', () => {
    expect(spec.columns.slice(0, 3).map(c => c.header)).toContain('Status');
  });

  it('declares correct column types', () => {
    const byHeader = new Map(spec.columns.map(c => [c.header, c]));
    expect(byHeader.get('CPU')?.type).toBe('cpu');
    expect(byHeader.get('Memory')?.type).toBe('memory');
    expect(byHeader.get('Restarts')?.type).toBe('number');
    expect(byHeader.get('Age')?.type).toBe('age');
  });

  it('computes values for a representative healthy pod', () => {
    const pod: KubeObject = {
      metadata: {
        name: 'web-pod-abc',
        namespace: 'prod',
        creationTimestamp: '2026-10-31T10:00:00Z',
        ownerReferences: [{ kind: 'ReplicaSet', name: 'web-pod' }]
      },
      spec: {
        nodeName: 'worker-node-1',
        containers: [{ name: 'web' }, { name: 'sidecar' }]
      },
      status: {
        phase: 'Running',
        qosClass: 'Guaranteed',
        initContainerStatuses: [{ restartCount: 1 }],
        containerStatuses: [
          { name: 'web', ready: true, restartCount: 2, state: { running: {} } },
          { name: 'sidecar', ready: true, restartCount: 0, state: { running: {} } }
        ]
      }
    };

    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(pod, ctx)]));
    expect(row).toEqual({
      Name: 'web-pod-abc',
      Namespace: 'prod',
      CPU: null,
      Memory: null,
      Container: '2/2',
      Restarts: 3,
      'Controlled By': 'ReplicaSet',
      Node: 'worker-node-1',
      QoS: 'Guaranteed',
      Status: 'Running',
      Age: '2026-10-31T10:00:00Z'
    });
  });

  it('computes status: CrashLoopBackOff', () => {
    const pod: KubeObject = {
      metadata: { name: 'p' },
      status: {
        phase: 'Running',
        containerStatuses: [
          { name: 'app', ready: false, state: { waiting: { reason: 'CrashLoopBackOff' } } }
        ]
      }
    };
    const statusCol = spec.columns.find(c => c.header === 'Status')!;
    expect(statusCol.value(pod, ctx)).toBe('CrashLoopBackOff');
  });

  it('computes status: ImagePullBackOff and ErrImagePull', () => {
    const pod1: KubeObject = {
      metadata: { name: 'p1' },
      status: {
        phase: 'Pending',
        containerStatuses: [
          { name: 'app', ready: false, state: { waiting: { reason: 'ImagePullBackOff' } } }
        ]
      }
    };
    const pod2: KubeObject = {
      metadata: { name: 'p2' },
      status: {
        phase: 'Pending',
        containerStatuses: [
          { name: 'app', ready: false, state: { waiting: { reason: 'ErrImagePull' } } }
        ]
      }
    };
    const statusCol = spec.columns.find(c => c.header === 'Status')!;
    expect(statusCol.value(pod1, ctx)).toBe('ImagePullBackOff');
    expect(statusCol.value(pod2, ctx)).toBe('ErrImagePull');
  });

  it('computes status: Terminating when deletionTimestamp is set', () => {
    const pod: KubeObject = {
      metadata: {
        name: 'p',
        deletionTimestamp: '2026-10-31T11:59:00Z'
      },
      status: {
        phase: 'Running',
        containerStatuses: [{ name: 'app', ready: true, state: { running: {} } }]
      }
    };
    const statusCol = spec.columns.find(c => c.header === 'Status')!;
    expect(statusCol.value(pod, ctx)).toBe('Terminating');
  });

  it('computes status: Completed', () => {
    const pod1: KubeObject = {
      metadata: { name: 'p1' },
      status: {
        phase: 'Succeeded'
      }
    };
    const pod2: KubeObject = {
      metadata: { name: 'p2' },
      status: {
        phase: 'Running',
        containerStatuses: [
          { name: 'c1', ready: false, state: { terminated: { exitCode: 0, reason: 'Completed' } } }
        ]
      }
    };
    const statusCol = spec.columns.find(c => c.header === 'Status')!;
    expect(statusCol.value(pod1, ctx)).toBe('Completed');
    expect(statusCol.value(pod2, ctx)).toBe('Completed');
  });

  it('computes status: Init:n/m and Init container failures', () => {
    const podInitRunning: KubeObject = {
      metadata: { name: 'p' },
      status: {
        phase: 'Pending',
        initContainerStatuses: [{ name: 'init-1', state: { running: {} } }]
      }
    };
    const podInitSecond: KubeObject = {
      metadata: { name: 'p' },
      status: {
        phase: 'Pending',
        initContainerStatuses: [
          { name: 'init-1', state: { terminated: { exitCode: 0 } } },
          { name: 'init-2', state: { running: {} } }
        ]
      }
    };
    const podInitCrash: KubeObject = {
      metadata: { name: 'p' },
      status: {
        phase: 'Pending',
        initContainerStatuses: [
          { name: 'init-1', state: { waiting: { reason: 'CrashLoopBackOff' } } }
        ]
      }
    };
    const podInitError: KubeObject = {
      metadata: { name: 'p' },
      status: {
        phase: 'Pending',
        initContainerStatuses: [
          { name: 'init-1', state: { terminated: { exitCode: 1, reason: 'Error' } } }
        ]
      }
    };

    const statusCol = spec.columns.find(c => c.header === 'Status')!;
    expect(statusCol.value(podInitRunning, ctx)).toBe('Init:0/1');
    expect(statusCol.value(podInitSecond, ctx)).toBe('Init:1/2');
    expect(statusCol.value(podInitCrash, ctx)).toBe('Init:CrashLoopBackOff');
    expect(statusCol.value(podInitError, ctx)).toBe('Init:Error');
  });

  it('computes status: ContainerCreating and OOMKilled', () => {
    const podCreating: KubeObject = {
      metadata: { name: 'p' },
      status: {
        phase: 'Pending',
        containerStatuses: [
          { name: 'app', ready: false, state: { waiting: { reason: 'ContainerCreating' } } }
        ]
      }
    };
    const podOOM: KubeObject = {
      metadata: { name: 'p' },
      status: {
        phase: 'Running',
        containerStatuses: [
          {
            name: 'app',
            ready: false,
            state: { terminated: { exitCode: 137, reason: 'OOMKilled' } }
          }
        ]
      }
    };

    const statusCol = spec.columns.find(c => c.header === 'Status')!;
    expect(statusCol.value(podCreating, ctx)).toBe('ContainerCreating');
    expect(statusCol.value(podOOM, ctx)).toBe('OOMKilled');
  });

  it('handles empty and odd pod objects gracefully without throwing', () => {
    const emptyPod: KubeObject = {};
    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(emptyPod, ctx)]));
    expect(row).toEqual({
      Name: '',
      Namespace: '',
      CPU: null,
      Memory: null,
      Container: '0/0',
      Restarts: 0,
      'Controlled By': null,
      Node: null,
      QoS: null,
      Status: 'Unknown',
      Age: null
    });
  });
});

describe('Deployment columns', () => {
  const spec = WORKLOAD_COLUMNS.find(c => c.group === 'apps' && c.resource === 'deployments')!;

  it('has exact headers in the exact order as benPocket', () => {
    const headers = spec.columns.map(c => c.header);
    expect(headers).toEqual(['Name', 'Namespace', 'Pods', 'Replicas', 'Age', 'Status']);
  });

  it('declares correct column types', () => {
    const byHeader = new Map(spec.columns.map(c => [c.header, c]));
    expect(byHeader.get('Replicas')?.type).toBe('number');
    expect(byHeader.get('Age')?.type).toBe('age');
  });

  it('computes values for a representative deployment', () => {
    const deployment: KubeObject = {
      metadata: {
        name: 'api-service',
        namespace: 'default',
        creationTimestamp: '2026-10-30T10:00:00Z'
      },
      spec: {
        replicas: 3
      },
      status: {
        readyReplicas: 3,
        updatedReplicas: 3,
        availableReplicas: 3
      }
    };

    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(deployment, ctx)]));
    expect(row).toEqual({
      Name: 'api-service',
      Namespace: 'default',
      Pods: '3/3',
      Replicas: 3,
      Age: '2026-10-30T10:00:00Z',
      Status: 'Running'
    });
  });

  it('shows Status: Pending when replicas are not fully ready', () => {
    const deployment: KubeObject = {
      metadata: { name: 'api-service', namespace: 'default' },
      spec: { replicas: 3 },
      status: { readyReplicas: 2 }
    };
    const statusCol = spec.columns.find(c => c.header === 'Status')!;
    expect(statusCol.value(deployment, ctx)).toBe('Pending');
  });

  it('handles empty deployment object without throwing', () => {
    const empty: KubeObject = {};
    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(empty, ctx)]));
    expect(row).toEqual({
      Name: '',
      Namespace: '',
      Pods: '0/0',
      Replicas: 0,
      Age: null,
      Status: 'Pending'
    });
  });
});

describe('StatefulSet columns', () => {
  const spec = WORKLOAD_COLUMNS.find(c => c.group === 'apps' && c.resource === 'statefulsets')!;

  it('has exact headers in the exact order as benPocket', () => {
    const headers = spec.columns.map(c => c.header);
    expect(headers).toEqual(['Name', 'Namespace', 'Pods', 'Replicas', 'Age']);
  });

  it('declares correct column types', () => {
    const byHeader = new Map(spec.columns.map(c => [c.header, c]));
    expect(byHeader.get('Replicas')?.type).toBe('number');
    expect(byHeader.get('Age')?.type).toBe('age');
  });

  it('computes values for a representative statefulset', () => {
    const sts: KubeObject = {
      metadata: {
        name: 'redis-cluster',
        namespace: 'database',
        creationTimestamp: '2026-10-29T10:00:00Z'
      },
      spec: { replicas: 3 },
      status: { readyReplicas: 3 }
    };

    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(sts, ctx)]));
    expect(row).toEqual({
      Name: 'redis-cluster',
      Namespace: 'database',
      Pods: '3/3',
      Replicas: 3,
      Age: '2026-10-29T10:00:00Z'
    });
  });

  it('handles empty statefulset object', () => {
    const empty: KubeObject = {};
    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(empty, ctx)]));
    expect(row).toEqual({
      Name: '',
      Namespace: '',
      Pods: '0/0',
      Replicas: 0,
      Age: null
    });
  });
});

describe('DaemonSet columns', () => {
  const spec = WORKLOAD_COLUMNS.find(c => c.group === 'apps' && c.resource === 'daemonsets')!;

  it('has exact headers in the exact order as benPocket', () => {
    const headers = spec.columns.map(c => c.header);
    expect(headers).toEqual([
      'Name',
      'Namespace',
      'Desired',
      'Current',
      'Ready',
      'Up-to-date',
      'Available',
      'Node Selector',
      'Age'
    ]);
  });

  it('declares correct column types', () => {
    const byHeader = new Map(spec.columns.map(c => [c.header, c]));
    expect(byHeader.get('Desired')?.type).toBe('number');
    expect(byHeader.get('Current')?.type).toBe('number');
    expect(byHeader.get('Ready')?.type).toBe('number');
    expect(byHeader.get('Up-to-date')?.type).toBe('number');
    expect(byHeader.get('Available')?.type).toBe('number');
    expect(byHeader.get('Age')?.type).toBe('age');
  });

  it('computes values for a representative daemonset', () => {
    const ds: KubeObject = {
      metadata: {
        name: 'fluentd',
        namespace: 'kube-system',
        creationTimestamp: '2026-10-28T10:00:00Z'
      },
      spec: {
        template: {
          spec: {
            nodeSelector: { 'kubernetes.io/os': 'linux', role: 'worker' }
          }
        }
      },
      status: {
        desiredNumberScheduled: 5,
        currentNumberScheduled: 5,
        numberReady: 4,
        updatedNumberScheduled: 5,
        numberAvailable: 4
      }
    };

    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(ds, ctx)]));
    expect(row).toEqual({
      Name: 'fluentd',
      Namespace: 'kube-system',
      Desired: 5,
      Current: 5,
      Ready: 4,
      'Up-to-date': 5,
      Available: 4,
      'Node Selector': 'kubernetes.io/os=linux, role=worker',
      Age: '2026-10-28T10:00:00Z'
    });
  });

  it('handles empty daemonset object', () => {
    const empty: KubeObject = {};
    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(empty, ctx)]));
    expect(row).toEqual({
      Name: '',
      Namespace: '',
      Desired: 0,
      Current: 0,
      Ready: 0,
      'Up-to-date': 0,
      Available: 0,
      'Node Selector': '-',
      Age: null
    });
  });
});

describe('ReplicaSet columns', () => {
  const spec = WORKLOAD_COLUMNS.find(c => c.group === 'apps' && c.resource === 'replicasets')!;

  it('has exact headers in the exact order as benPocket', () => {
    const headers = spec.columns.map(c => c.header);
    expect(headers).toEqual(['Name', 'Namespace', 'Desired', 'Current', 'Ready', 'Age']);
  });

  it('declares correct column types', () => {
    const byHeader = new Map(spec.columns.map(c => [c.header, c]));
    expect(byHeader.get('Desired')?.type).toBe('number');
    expect(byHeader.get('Current')?.type).toBe('number');
    expect(byHeader.get('Ready')?.type).toBe('number');
    expect(byHeader.get('Age')?.type).toBe('age');
  });

  it('computes values for a representative replicaset', () => {
    const rs: KubeObject = {
      metadata: {
        name: 'frontend-rs-1',
        namespace: 'prod',
        creationTimestamp: '2026-10-27T10:00:00Z'
      },
      spec: { replicas: 3 },
      status: { replicas: 3, readyReplicas: 3 }
    };

    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(rs, ctx)]));
    expect(row).toEqual({
      Name: 'frontend-rs-1',
      Namespace: 'prod',
      Desired: 3,
      Current: 3,
      Ready: 3,
      Age: '2026-10-27T10:00:00Z'
    });
  });

  it('handles empty replicaset object', () => {
    const empty: KubeObject = {};
    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(empty, ctx)]));
    expect(row).toEqual({
      Name: '',
      Namespace: '',
      Desired: 0,
      Current: 0,
      Ready: 0,
      Age: null
    });
  });
});

describe('Job columns', () => {
  const spec = WORKLOAD_COLUMNS.find(c => c.group === 'batch' && c.resource === 'jobs')!;

  it('has exact headers in the exact order as benPocket', () => {
    const headers = spec.columns.map(c => c.header);
    expect(headers).toEqual(['Name', 'Namespace', 'Completions', 'Age', 'Conditions']);
  });

  it('declares correct column types', () => {
    const byHeader = new Map(spec.columns.map(c => [c.header, c]));
    expect(byHeader.get('Age')?.type).toBe('age');
  });

  it('computes values for a completed job', () => {
    const job: KubeObject = {
      metadata: {
        name: 'migrate-db',
        namespace: 'default',
        creationTimestamp: '2026-10-26T10:00:00Z'
      },
      spec: { completions: 1 },
      status: {
        succeeded: 1,
        conditions: [{ type: 'Complete', status: 'True' }]
      }
    };

    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(job, ctx)]));
    expect(row).toEqual({
      Name: 'migrate-db',
      Namespace: 'default',
      Completions: '1/1',
      Age: '2026-10-26T10:00:00Z',
      Conditions: 'Complete'
    });
  });

  it('computes values for a running and failed job', () => {
    const runningJob: KubeObject = {
      metadata: { name: 'backup-task', namespace: 'default' },
      spec: { completions: 2 },
      status: { succeeded: 0, failed: 0 }
    };
    const failedJob: KubeObject = {
      metadata: { name: 'failing-task', namespace: 'default' },
      spec: { completions: 1 },
      status: { succeeded: 0, failed: 1, conditions: [{ type: 'Failed', status: 'True' }] }
    };

    const rowRunning = Object.fromEntries(
      spec.columns.map(c => [c.header, c.value(runningJob, ctx)])
    );
    expect(rowRunning.Conditions).toBe('Running');

    const rowFailed = Object.fromEntries(
      spec.columns.map(c => [c.header, c.value(failedJob, ctx)])
    );
    expect(rowFailed.Conditions).toBe('Failed');
  });

  it('handles empty job object', () => {
    const empty: KubeObject = {};
    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(empty, ctx)]));
    expect(row).toEqual({
      Name: '',
      Namespace: '',
      Completions: '0/1',
      Age: null,
      Conditions: 'Running'
    });
  });
});

describe('CronJob columns', () => {
  const spec = WORKLOAD_COLUMNS.find(c => c.group === 'batch' && c.resource === 'cronjobs')!;

  it('has exact headers in the exact order as benPocket', () => {
    const headers = spec.columns.map(c => c.header);
    expect(headers).toEqual([
      'Name',
      'Namespace',
      'Schedule',
      'Suspend',
      'Active',
      'Last schedule',
      'Next execution',
      'Time zone',
      'Age'
    ]);
  });

  it('declares correct column types', () => {
    const byHeader = new Map(spec.columns.map(c => [c.header, c]));
    expect(byHeader.get('Active')?.type).toBe('number');
    expect(byHeader.get('Age')?.type).toBe('age');
  });

  it('computes values for a representative active cronjob', () => {
    const cronJob: KubeObject = {
      metadata: {
        name: 'nightly-backup',
        namespace: 'ops',
        creationTimestamp: '2026-10-25T10:00:00Z'
      },
      spec: {
        schedule: '0 2 * * *',
        suspend: false,
        timeZone: 'UTC'
      },
      status: {
        active: [{ name: 'job-1' }],
        lastScheduleTime: '2026-10-31T11:45:00Z' // 15 mins before ctx.now (12:00:00Z)
      }
    };

    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(cronJob, ctx)]));
    expect(row).toEqual({
      Name: 'nightly-backup',
      Namespace: 'ops',
      Schedule: '0 2 * * *',
      Suspend: 'false',
      Active: 1,
      'Last schedule': '15m',
      'Next execution': '-',
      'Time zone': 'UTC',
      Age: '2026-10-25T10:00:00Z'
    });
  });

  it('computes Next execution as N/A when suspend is true', () => {
    const suspended: KubeObject = {
      metadata: { name: 'stopped' },
      spec: { suspend: true }
    };
    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(suspended, ctx)]));
    expect(row.Suspend).toBe('true');
    expect(row['Next execution']).toBe('N/A');
  });

  it('handles empty cronjob object', () => {
    const empty: KubeObject = {};
    const row = Object.fromEntries(spec.columns.map(c => [c.header, c.value(empty, ctx)]));
    expect(row).toEqual({
      Name: '',
      Namespace: '',
      Schedule: '-',
      Suspend: 'false',
      Active: 0,
      'Last schedule': '-',
      'Next execution': '-',
      'Time zone': '-',
      Age: null
    });
  });
});
