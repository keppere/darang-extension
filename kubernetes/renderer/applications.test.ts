import { describe, expect, it } from 'vitest';
import {
  applicationStatusTone,
  compareVersions,
  computeApplicationStatus,
  extractWorkloadSummary,
  formatWorkloadCounts,
  groupApplications,
  pickNewestVersion
} from './applications';

describe('extractWorkloadSummary', () => {
  it('excludes a workload with no app labels and no helm annotation', () => {
    const item = {
      kind: 'Deployment',
      metadata: { name: 'bare-deploy', namespace: 'default', labels: { env: 'prod' } }
    };
    expect(extractWorkloadSummary(item)).toBeNull();
  });

  it('includes a workload with app.kubernetes.io/name', () => {
    const item = {
      kind: 'Deployment',
      metadata: {
        name: 'web-deploy',
        namespace: 'default',
        labels: { 'app.kubernetes.io/name': 'web' }
      },
      spec: { replicas: 3 },
      status: { readyReplicas: 3 }
    };
    const summary = extractWorkloadSummary(item);
    expect(summary).not.toBeNull();
    expect(summary?.name).toBe('web-deploy');
    expect(summary?.ready).toBe(3);
    expect(summary?.wanted).toBe(3);
    expect(summary?.status).toBe('Running');
  });

  it('includes a workload with meta.helm.sh/release-name annotation', () => {
    const item = {
      kind: 'StatefulSet',
      metadata: {
        name: 'redis-master',
        namespace: 'db',
        annotations: { 'meta.helm.sh/release-name': 'my-redis' }
      },
      spec: { replicas: 1 },
      status: { readyReplicas: 0 }
    };
    const summary = extractWorkloadSummary(item);
    expect(summary).not.toBeNull();
    expect(summary?.kind).toBe('StatefulSet');
    expect(summary?.ready).toBe(0);
    expect(summary?.wanted).toBe(1);
    expect(summary?.status).toBe('Pending');
  });

  it('extracts DaemonSet desired and ready numbers correctly', () => {
    const item = {
      kind: 'DaemonSet',
      metadata: {
        name: 'fluentd',
        namespace: 'logging',
        labels: { 'app.kubernetes.io/name': 'fluentd' }
      },
      status: { desiredNumberScheduled: 5, numberReady: 4 }
    };
    const summary = extractWorkloadSummary(item);
    expect(summary?.kind).toBe('DaemonSet');
    expect(summary?.wanted).toBe(5);
    expect(summary?.ready).toBe(4);
    expect(summary?.status).toBe('Pending');
  });
});

describe('compareVersions and pickNewestVersion', () => {
  it('compares simple semver versions correctly', () => {
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.2.0', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('v1.5.0', '1.4.9')).toBeGreaterThan(0);
  });

  it('picks the newest version from an array', () => {
    expect(pickNewestVersion(['1.2.0', '1.10.0', '1.3.5'])).toBe('1.10.0');
    expect(pickNewestVersion(['v2.1.0', '2.0.5', '1.99.0'])).toBe('v2.1.0');
  });

  it('returns — when no valid versions exist', () => {
    expect(pickNewestVersion([])).toBe('—');
    expect(pickNewestVersion(['', '   '])).toBe('—');
  });

  it('returns the first version when all are identical', () => {
    expect(pickNewestVersion(['1.0.0', '1.0.0'])).toBe('1.0.0');
  });
});

describe('computeApplicationStatus', () => {
  const mkWorkload = (ready: number, wanted: number) => ({
    kind: 'Deployment' as const,
    name: 'w',
    namespace: 'ns',
    ready,
    wanted,
    status: '',
    creationTimestamp: '',
    labels: {},
    annotations: {},
    raw: {}
  });

  it('returns Stopped when all workloads have wanted === 0', () => {
    expect(computeApplicationStatus([mkWorkload(0, 0)])).toBe('Stopped');
    expect(computeApplicationStatus([mkWorkload(0, 0), mkWorkload(0, 0)])).toBe('Stopped');
  });

  it('returns Degraded when at least one workload has wanted > 0 and ready === 0', () => {
    expect(computeApplicationStatus([mkWorkload(0, 2)])).toBe('Degraded');
    expect(computeApplicationStatus([mkWorkload(2, 2), mkWorkload(0, 1)])).toBe('Degraded');
    expect(computeApplicationStatus([mkWorkload(1, 2), mkWorkload(0, 1)])).toBe('Degraded');
  });

  it('returns Running when every workload is fully ready and total wanted > 0', () => {
    expect(computeApplicationStatus([mkWorkload(2, 2)])).toBe('Running');
    expect(computeApplicationStatus([mkWorkload(3, 3), mkWorkload(1, 1)])).toBe('Running');
    // Workload with 0/0 alongside a fully ready workload stays Running
    expect(computeApplicationStatus([mkWorkload(2, 2), mkWorkload(0, 0)])).toBe('Running');
  });

  it('returns Pending when some replicas are not ready yet, but none have ready === 0 with wanted > 0', () => {
    expect(computeApplicationStatus([mkWorkload(2, 3)])).toBe('Pending');
    expect(computeApplicationStatus([mkWorkload(2, 2), mkWorkload(1, 2)])).toBe('Pending');
    expect(computeApplicationStatus([mkWorkload(1, 3), mkWorkload(0, 0)])).toBe('Pending');
  });
});

describe('formatWorkloadCounts', () => {
  it('formats single workload kind', () => {
    const items = [
      {
        kind: 'Deployment' as const,
        name: 'd1',
        namespace: 'ns',
        ready: 1,
        wanted: 1,
        status: '',
        creationTimestamp: '',
        labels: {},
        annotations: {},
        raw: {}
      }
    ];
    expect(formatWorkloadCounts(items)).toBe('1 Deployment');
  });

  it('formats multiple workload kinds with pluralization in standard order', () => {
    const items = [
      {
        kind: 'Deployment' as const,
        name: 'd1',
        namespace: 'ns',
        ready: 1,
        wanted: 1,
        status: '',
        creationTimestamp: '',
        labels: {},
        annotations: {},
        raw: {}
      },
      {
        kind: 'Deployment' as const,
        name: 'd2',
        namespace: 'ns',
        ready: 1,
        wanted: 1,
        status: '',
        creationTimestamp: '',
        labels: {},
        annotations: {},
        raw: {}
      },
      {
        kind: 'StatefulSet' as const,
        name: 's1',
        namespace: 'ns',
        ready: 1,
        wanted: 1,
        status: '',
        creationTimestamp: '',
        labels: {},
        annotations: {},
        raw: {}
      },
      {
        kind: 'DaemonSet' as const,
        name: 'ds1',
        namespace: 'ns',
        ready: 1,
        wanted: 1,
        status: '',
        creationTimestamp: '',
        labels: {},
        annotations: {},
        raw: {}
      }
    ];
    expect(formatWorkloadCounts(items)).toBe('2 Deployments, 1 StatefulSet, 1 DaemonSet');
  });
});

describe('groupApplications', () => {
  it('groups several workloads of one app together', () => {
    const items = [
      {
        kind: 'Deployment',
        metadata: {
          name: 'store-api',
          namespace: 'shop',
          creationTimestamp: '2026-10-01T10:00:00Z',
          labels: {
            'app.kubernetes.io/name': 'store',
            'app.kubernetes.io/instance': 'ecommerce',
            'app.kubernetes.io/version': '1.0.0',
            'app.kubernetes.io/managed-by': 'Helm'
          }
        },
        spec: { replicas: 2 },
        status: { readyReplicas: 2 }
      },
      {
        kind: 'StatefulSet',
        metadata: {
          name: 'store-db',
          namespace: 'shop',
          creationTimestamp: '2026-09-01T10:00:00Z', // older
          labels: {
            'app.kubernetes.io/name': 'store',
            'app.kubernetes.io/instance': 'ecommerce',
            'app.kubernetes.io/version': '1.2.0',
            'app.kubernetes.io/managed-by': 'Helm'
          }
        },
        spec: { replicas: 1 },
        status: { readyReplicas: 1 }
      }
    ];

    const apps = groupApplications(items);
    expect(apps).toHaveLength(1);
    const app = apps[0];

    expect(app.key).toBe('shop/ecommerce');
    expect(app.instance).toBe('ecommerce');
    expect(app.application).toBe('store');
    expect(app.namespace).toBe('shop');
    expect(app.managedBy).toBe('Helm');
    expect(app.version).toBe('1.2.0'); // newest by semver
    expect(app.workloads).toBe('1 Deployment, 1 StatefulSet');
    expect(app.ready).toBe('3/3');
    expect(app.readyCount).toBe(3);
    expect(app.wantedCount).toBe(3);
    expect(app.age).toBe('2026-09-01T10:00:00Z'); // oldest
    expect(app.status).toBe('Running');
    expect(app.labelSelector).toBe('app.kubernetes.io/instance=ecommerce');
    expect(app.items).toHaveLength(2);
  });

  it('excludes workloads without any app label or helm annotation', () => {
    const items = [
      {
        kind: 'Deployment',
        metadata: {
          name: 'unrelated',
          namespace: 'default',
          labels: { tier: 'backend' }
        }
      }
    ];
    expect(groupApplications(items)).toEqual([]);
  });

  it('handles Helm release-name annotation when labels are absent', () => {
    const items = [
      {
        kind: 'Deployment',
        metadata: {
          name: 'redis-server',
          namespace: 'default',
          annotations: {
            'meta.helm.sh/release-name': 'my-redis'
          }
        },
        spec: {
          replicas: 1,
          selector: { matchLabels: { 'app.kubernetes.io/instance': 'my-redis' } }
        },
        status: { readyReplicas: 1 }
      }
    ];

    const apps = groupApplications(items);
    expect(apps).toHaveLength(1);
    const app = apps[0];
    expect(app.instance).toBe('redis-server'); // grouped by workload name
    expect(app.managedBy).toBe('Helm');
    // Uses workload's own selector
    expect(app.labelSelector).toBe('app.kubernetes.io/instance=my-redis');
  });

  it('selects selector in order of instance, part-of, name, or workload selector', () => {
    // 1. instance present
    const withInstance = groupApplications([
      {
        kind: 'Deployment',
        metadata: {
          name: 'd1',
          namespace: 'n1',
          labels: {
            'app.kubernetes.io/instance': 'inst-1',
            'app.kubernetes.io/part-of': 'part-1',
            'app.kubernetes.io/name': 'name-1'
          }
        }
      }
    ]);
    expect(withInstance[0].labelSelector).toBe('app.kubernetes.io/instance=inst-1');

    // 2. part-of present (no instance)
    const withPartOf = groupApplications([
      {
        kind: 'Deployment',
        metadata: {
          name: 'd2',
          namespace: 'n1',
          labels: {
            'app.kubernetes.io/part-of': 'part-2',
            'app.kubernetes.io/name': 'name-2'
          }
        }
      }
    ]);
    expect(withPartOf[0].labelSelector).toBe('app.kubernetes.io/part-of=part-2');

    // 3. name present (no instance, no part-of)
    const withName = groupApplications([
      {
        kind: 'Deployment',
        metadata: {
          name: 'd3',
          namespace: 'n1',
          labels: {
            'app.kubernetes.io/name': 'name-3'
          }
        }
      }
    ]);
    expect(withName[0].labelSelector).toBe('app.kubernetes.io/name=name-3');

    // 4. only managed-by -> uses workload selector
    const withManagedBy = groupApplications([
      {
        kind: 'Deployment',
        metadata: {
          name: 'd4',
          namespace: 'n1',
          labels: {
            'app.kubernetes.io/managed-by': 'custom-tool'
          }
        },
        spec: {
          selector: { matchLabels: { role: 'worker' } }
        }
      }
    ]);
    expect(withManagedBy[0].labelSelector).toBe('role=worker');
  });

  it('sorts applications by namespace then instance', () => {
    const items = [
      {
        kind: 'Deployment',
        metadata: {
          name: 'z-app',
          namespace: 'zeta',
          labels: { 'app.kubernetes.io/instance': 'z-app' }
        }
      },
      {
        kind: 'Deployment',
        metadata: {
          name: 'b-app',
          namespace: 'alpha',
          labels: { 'app.kubernetes.io/instance': 'b-app' }
        }
      },
      {
        kind: 'Deployment',
        metadata: {
          name: 'a-app',
          namespace: 'alpha',
          labels: { 'app.kubernetes.io/instance': 'a-app' }
        }
      }
    ];

    const apps = groupApplications(items);
    expect(apps.map(a => `${a.namespace}/${a.instance}`)).toEqual([
      'alpha/a-app',
      'alpha/b-app',
      'zeta/z-app'
    ]);
  });
});

describe('applicationStatusTone', () => {
  it('evaluates Ready column tones correctly', () => {
    expect(applicationStatusTone('3/3', 'Ready')).toBe('success');
    expect(applicationStatusTone('0/0', 'Ready')).toBe('neutral');
    expect(applicationStatusTone('0/2', 'Ready')).toBe('error');
    expect(applicationStatusTone('1/3', 'Ready')).toBe('warning');
  });

  it('delegates other columns to kubeStatusTone', () => {
    expect(applicationStatusTone('Running', 'Status')).toBe('success');
    expect(applicationStatusTone('Pending', 'Status')).toBe('warning');
    expect(applicationStatusTone('Degraded', 'Status')).toBe('warning');
    expect(applicationStatusTone('Stopped', 'Status')).toBe('neutral');
  });
});
