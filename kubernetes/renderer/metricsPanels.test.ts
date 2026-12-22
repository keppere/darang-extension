import { describe, expect, it } from 'vitest';
import {
  clampRange,
  findPodNamesForObject,
  findPodsForObject,
  formatAvailableSpan,
  hasMetricsPanel,
  ingressServiceNames,
  isRangeDisabled,
  matchesSelector,
  nodeResourceTotals,
  panelKindFor,
  podResourceTotals
} from './metricsPanels';

describe('metricsPanels', () => {
  describe('panelKindFor and hasMetricsPanel', () => {
    it('returns panel kind for supported kinds (string or object)', () => {
      expect(panelKindFor('Pod')).toBe('pod');
      expect(panelKindFor({ kind: 'Pod' })).toBe('pod');
      expect(hasMetricsPanel('Pod')).toBe(true);

      expect(panelKindFor('Node')).toBe('node');
      expect(panelKindFor({ kind: 'Node' })).toBe('node');

      expect(panelKindFor('Namespace')).toBe('namespace');
      expect(panelKindFor({ kind: 'Namespace' })).toBe('namespace');

      expect(panelKindFor('Service')).toBe('service');
      expect(panelKindFor({ kind: 'Service' })).toBe('service');

      expect(panelKindFor('Ingress')).toBe('ingress');
      expect(panelKindFor({ kind: 'Ingress' })).toBe('ingress');

      const workloads = ['Deployment', 'ReplicaSet', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob'];
      for (const kind of workloads) {
        expect(panelKindFor(kind)).toBe('workload');
        expect(panelKindFor({ kind })).toBe('workload');
        expect(hasMetricsPanel(kind)).toBe(true);
      }
    });

    it('returns null / false for kinds without metrics panel', () => {
      expect(panelKindFor('ConfigMap')).toBeNull();
      expect(panelKindFor({ kind: 'ConfigMap' })).toBeNull();
      expect(hasMetricsPanel('ConfigMap')).toBe(false);

      expect(panelKindFor('Secret')).toBeNull();
      expect(panelKindFor('PersistentVolumeClaim')).toBeNull();
      expect(panelKindFor('ServiceAccount')).toBeNull();
      expect(panelKindFor(null)).toBeNull();
      expect(panelKindFor(undefined)).toBeNull();
      expect(panelKindFor({})).toBeNull();
    });
  });

  describe('podResourceTotals', () => {
    it('sums requests and limits across containers and excludes init containers', () => {
      const pod = {
        kind: 'Pod',
        spec: {
          initContainers: [
            {
              name: 'init-1',
              resources: {
                requests: { cpu: '2', memory: '4Gi' },
                limits: { cpu: '4', memory: '8Gi' }
              }
            }
          ],
          containers: [
            {
              name: 'app',
              resources: {
                requests: { cpu: '250m', memory: '128Mi' },
                limits: { cpu: '1000m', memory: '512Mi' }
              }
            },
            {
              name: 'sidecar',
              resources: {
                requests: { cpu: '0.5', memory: '1Gi' },
                limits: { cpu: '1', memory: '2Gi' }
              }
            }
          ]
        }
      };

      const totals = podResourceTotals(pod);
      // cpuRequest: 0.25 + 0.5 = 0.75 cores
      expect(totals.cpuRequest).toBe(0.75);
      // cpuLimit: 1.0 + 1.0 = 2 cores
      expect(totals.cpuLimit).toBe(2);
      // memoryRequest: 128 + 1024 = 1152 MiB
      expect(totals.memoryRequest).toBe(1152);
      // memoryLimit: 512 + 2048 = 2560 MiB
      expect(totals.memoryLimit).toBe(2560);
    });

    it('handles missing values and leaves unset fields undefined', () => {
      const podOnlyCpuReq = {
        kind: 'Pod',
        spec: {
          containers: [
            {
              name: 'c1',
              resources: {
                requests: { cpu: '100m' }
              }
            },
            {
              name: 'c2'
            }
          ]
        }
      };

      const totals = podResourceTotals(podOnlyCpuReq);
      expect(totals.cpuRequest).toBe(0.1);
      expect(totals.cpuLimit).toBeUndefined();
      expect(totals.memoryRequest).toBeUndefined();
      expect(totals.memoryLimit).toBeUndefined();
    });

    it('returns empty object when pod has no containers or spec', () => {
      expect(podResourceTotals(null)).toEqual({});
      expect(podResourceTotals({})).toEqual({});
      expect(podResourceTotals({ spec: {} })).toEqual({});
      expect(podResourceTotals({ spec: { containers: [] } })).toEqual({});
    });
  });

  describe('nodeResourceTotals', () => {
    it('extracts allocatable and capacity in cores and MiB', () => {
      const node = {
        kind: 'Node',
        status: {
          allocatable: {
            cpu: '3800m',
            memory: '16000000Ki' // 16000000 * 1024 / 1024 / 1024 = 15625 MiB
          },
          capacity: {
            cpu: '4',
            memory: '16384Mi'
          }
        }
      };

      const totals = nodeResourceTotals(node);
      expect(totals.cpuAllocatable).toBe(3.8);
      expect(totals.memoryAllocatable).toBe(15625);
      expect(totals.cpuCapacity).toBe(4);
      expect(totals.memoryCapacity).toBe(16384);
    });

    it('returns empty object for missing status or fields', () => {
      expect(nodeResourceTotals(null)).toEqual({});
      expect(nodeResourceTotals({})).toEqual({});
      expect(nodeResourceTotals({ status: {} })).toEqual({});
    });
  });

  describe('matchesSelector', () => {
    it('matches matchLabels', () => {
      const selector = { matchLabels: { app: 'web', env: 'prod' } };
      expect(matchesSelector({ app: 'web', env: 'prod', tier: 'frontend' }, selector)).toBe(true);
      expect(matchesSelector({ app: 'web' }, selector)).toBe(false);
      expect(matchesSelector({ app: 'web', env: 'dev' }, selector)).toBe(false);
    });

    it('matches matchExpressions (In, NotIn, Exists, DoesNotExist)', () => {
      const selector = {
        matchExpressions: [
          { key: 'env', operator: 'In', values: ['prod', 'stage'] },
          { key: 'tier', operator: 'NotIn', values: ['batch'] },
          { key: 'ready', operator: 'Exists' },
          { key: 'deprecated', operator: 'DoesNotExist' }
        ]
      };

      expect(matchesSelector({ env: 'prod', ready: 'true' }, selector)).toBe(true);
      expect(matchesSelector({ env: 'dev', ready: 'true' }, selector)).toBe(false);
      expect(matchesSelector({ env: 'prod', tier: 'batch', ready: 'true' }, selector)).toBe(false);
      expect(matchesSelector({ env: 'prod' }, selector)).toBe(false); // missing ready
      expect(matchesSelector({ env: 'prod', ready: 'true', deprecated: 'yes' }, selector)).toBe(
        false
      );
    });

    it('matches plain Service selector map', () => {
      const selector = { app: 'api', version: 'v2' };
      expect(matchesSelector({ app: 'api', version: 'v2', extra: '1' }, selector)).toBe(true);
      expect(matchesSelector({ app: 'api' }, selector)).toBe(false);
      expect(matchesSelector({}, selector)).toBe(false);
    });
  });

  describe('ingressServiceNames', () => {
    it('extracts service names from defaultBackend and http paths', () => {
      const ingress = {
        kind: 'Ingress',
        spec: {
          defaultBackend: {
            service: { name: 'default-svc' }
          },
          rules: [
            {
              http: {
                paths: [
                  { backend: { service: { name: 'web-svc' } } },
                  { backend: { serviceName: 'api-svc' } }
                ]
              }
            }
          ]
        }
      };

      expect(ingressServiceNames(ingress).sort()).toEqual(['api-svc', 'default-svc', 'web-svc']);
    });
  });

  describe('findPodsForObject and findPodNamesForObject', () => {
    const candidatePods = [
      {
        metadata: {
          name: 'pod-direct',
          namespace: 'default',
          labels: { app: 'web' }
        }
      },
      {
        metadata: {
          name: 'my-cronjob-2849102-abcde',
          namespace: 'default',
          labels: { job: 'cron' }
        }
      },
      {
        metadata: {
          name: 'other-cronjob-12345',
          namespace: 'default',
          labels: {}
        }
      },
      {
        metadata: {
          name: 'web-deploy-689b7-1',
          namespace: 'default',
          labels: { app: 'web', tier: 'frontend' }
        }
      },
      {
        metadata: {
          name: 'api-svc-pod',
          namespace: 'default',
          labels: { app: 'api' }
        }
      },
      {
        metadata: {
          name: 'kube-system-pod',
          namespace: 'kube-system',
          labels: { app: 'dns' }
        }
      }
    ];

    it('matches Pod directly by name and namespace', () => {
      const podObj = {
        kind: 'Pod',
        metadata: { name: 'pod-direct', namespace: 'default' }
      };
      const names = findPodNamesForObject(podObj, candidatePods);
      expect(names).toEqual(['pod-direct']);
    });

    it('matches Namespace: all pods in the namespace', () => {
      const nsObj = {
        kind: 'Namespace',
        metadata: { name: 'default' }
      };
      const names = findPodNamesForObject(nsObj, candidatePods);
      expect(names).toEqual([
        'pod-direct',
        'my-cronjob-2849102-abcde',
        'other-cronjob-12345',
        'web-deploy-689b7-1',
        'api-svc-pod'
      ]);
    });

    it('matches CronJob by name prefix rule', () => {
      const cronJob = {
        kind: 'CronJob',
        metadata: { name: 'my-cronjob', namespace: 'default' }
      };
      const names = findPodNamesForObject(cronJob, candidatePods);
      expect(names).toEqual(['my-cronjob-2849102-abcde']);
    });

    it('matches Workload (Deployment) by label selector', () => {
      const deployment = {
        kind: 'Deployment',
        metadata: { name: 'web-deploy', namespace: 'default' },
        spec: {
          selector: {
            matchLabels: { app: 'web' }
          }
        }
      };
      const names = findPodNamesForObject(deployment, candidatePods);
      expect(names).toEqual(['pod-direct', 'web-deploy-689b7-1']);
    });

    it('matches Service by selector map', () => {
      const service = {
        kind: 'Service',
        metadata: { name: 'api-service', namespace: 'default' },
        spec: {
          selector: { app: 'api' }
        }
      };
      const names = findPodNamesForObject(service, candidatePods);
      expect(names).toEqual(['api-svc-pod']);
    });

    it('matches Ingress via backend services', () => {
      const ingress = {
        kind: 'Ingress',
        metadata: { name: 'main-ingress', namespace: 'default' },
        spec: {
          rules: [
            {
              http: {
                paths: [{ backend: { service: { name: 'api-service' } } }]
              }
            }
          ]
        }
      };
      const services = [
        {
          kind: 'Service',
          metadata: { name: 'api-service', namespace: 'default' },
          spec: { selector: { app: 'api' } }
        }
      ];

      const matched = findPodsForObject(ingress, candidatePods, services);
      expect(matched.map(p => p.metadata.name)).toEqual(['api-svc-pod']);
    });

    it('returns empty array for kinds without pod set', () => {
      expect(findPodsForObject({ kind: 'ConfigMap' }, candidatePods)).toEqual([]);
      expect(findPodsForObject(null, candidatePods)).toEqual([]);
    });
  });

  describe('range controls and clamping', () => {
    it('isRangeDisabled checks if range duration is greater than available span', () => {
      const span10m = 10 * 60 * 1000;
      expect(isRangeDisabled(5 * 60 * 1000, span10m)).toBe(false);
      expect(isRangeDisabled(15 * 60 * 1000, span10m)).toBe(true);
      expect(isRangeDisabled(60 * 60 * 1000, span10m)).toBe(true);
    });

    it('formatAvailableSpan formats seconds, minutes and hours', () => {
      expect(formatAvailableSpan(0)).toBe('0s');
      expect(formatAvailableSpan(45_000)).toBe('45s');
      expect(formatAvailableSpan(60_000)).toBe('1m');
      expect(formatAvailableSpan(90_000)).toBe('1m 30s');
      expect(formatAvailableSpan(10 * 60 * 1000)).toBe('10m');
      expect(formatAvailableSpan(3600_000)).toBe('1h');
      expect(formatAvailableSpan(3600_000 + 15 * 60 * 1000)).toBe('1h 15m');
    });

    it('clampRange clamps down to largest option <= available span, or minimum 5m', () => {
      const span20m = 20 * 60 * 1000;
      // 1h requested but only 20m available -> clamps to 15m
      expect(clampRange(60 * 60 * 1000, span20m)).toBe(15 * 60 * 1000);
      // 5m requested and 20m available -> keeps 5m
      expect(clampRange(5 * 60 * 1000, span20m)).toBe(5 * 60 * 1000);
      // 15m requested and 2m available -> falls back to 5m
      expect(clampRange(15 * 60 * 1000, 2 * 60 * 1000)).toBe(5 * 60 * 1000);
    });
  });
});
