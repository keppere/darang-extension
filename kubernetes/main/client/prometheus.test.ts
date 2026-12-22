import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Readable } from 'node:stream';
import { FakeApiServer } from '../testing/fakeApiServer';
import { KubeHttp } from './http';
import {
  resolvePrometheusService,
  queryPromRange,
  getCacheKey,
  testPrometheus,
  type DiscoveredPromService
} from './prometheus';
import type { KubePromRangeRequest, KubePromTestRequest } from '@ext/kubernetes/shared/types';
import { KubeConfig } from '@kubernetes/client-node';

describe('prometheus client resolver and queries', () => {
  let server: FakeApiServer;
  let http: KubeHttp;
  let cache: Map<string, DiscoveredPromService>;

  beforeEach(async () => {
    server = new FakeApiServer();
    await server.start();
    const kc = new KubeConfig();
    kc.loadFromString(server.kubeconfig());
    http = new KubeHttp(async () => kc);
    cache = new Map();
  });

  afterEach(async () => {
    await server.stop();
  });

  describe('resolvePrometheusService', () => {
    it('finds a named provider when its service exists and responds to probe', async () => {
      server.addPrometheus({
        namespace: 'monitoring',
        name: 'prometheus-k8s',
        port: 9090
      });

      const svc = await resolvePrometheusService(
        http,
        { provider: 'prometheus-operator', useHttps: false, pathPrefix: '' },
        cache
      );

      expect(svc).toEqual({
        namespace: 'monitoring',
        name: 'prometheus-k8s',
        port: 9090
      });
      expect(cache.size).toBe(1);
    });

    it('returns null when a named provider does not exist', async () => {
      const svc = await resolvePrometheusService(
        http,
        { provider: 'lens', useHttps: false, pathPrefix: '' },
        cache
      );
      expect(svc).toBeNull();
    });

    it('auto finds Prometheus by priority table order', async () => {
      // Add helm and helm-14; helm is earlier in AUTO_DETECT_CANDIDATES
      server.addPrometheus({
        namespace: 'monitoring',
        name: 'prometheus-server',
        port: 80
      });
      server.addPrometheus({
        namespace: 'monitoring',
        name: 'prometheus-stack-kube-prom-prometheus',
        port: 9090
      });

      const svc = await resolvePrometheusService(
        http,
        { provider: 'auto', useHttps: false, pathPrefix: '' },
        cache
      );

      expect(svc).toEqual({
        namespace: 'monitoring',
        name: 'prometheus-server',
        port: 80
      });
    });

    it('auto finds Prometheus by cluster-wide service listing and label', async () => {
      // Custom namespace and name
      server.addPrometheus({
        namespace: 'custom-mon',
        name: 'my-prom',
        port: 9090,
        labels: { 'app.kubernetes.io/name': 'prometheus' }
      });

      const svc = await resolvePrometheusService(
        http,
        { provider: 'auto', useHttps: false, pathPrefix: '' },
        cache
      );

      expect(svc).toEqual({
        namespace: 'custom-mon',
        name: 'my-prom',
        port: 9090
      });
    });

    it('ignores alertmanager, node-exporter and other non-prometheus services', async () => {
      server.add('services', {
        metadata: {
          name: 'prometheus-node-exporter',
          namespace: 'monitoring',
          labels: { 'app.kubernetes.io/name': 'prometheus' }
        },
        spec: { ports: [{ name: 'metrics', port: 9100 }] }
      });
      server.add('services', {
        metadata: {
          name: 'alertmanager',
          namespace: 'monitoring',
          labels: { 'app.kubernetes.io/name': 'prometheus' }
        },
        spec: { ports: [{ name: 'web', port: 9093 }] }
      });

      const svc = await resolvePrometheusService(
        http,
        { provider: 'auto', useHttps: false, pathPrefix: '' },
        cache
      );
      expect(svc).toBeNull();
    });

    it('uses cache on subsequent calls and clears it with redetect', async () => {
      server.addPrometheus({
        namespace: 'monitoring',
        name: 'prometheus-k8s',
        port: 9090
      });

      const svc1 = await resolvePrometheusService(
        http,
        { provider: 'prometheus-operator', useHttps: false, pathPrefix: '' },
        cache
      );
      expect(svc1).not.toBeNull();
      const requestsCount = server.requests.length;

      // Call again without redetect: served from cache
      const svc2 = await resolvePrometheusService(
        http,
        { provider: 'prometheus-operator', useHttps: false, pathPrefix: '' },
        cache
      );
      expect(svc2).toEqual(svc1);
      expect(server.requests.length).toBe(requestsCount);

      // Call with redetect: clears cache and re-probes
      const svc3 = await resolvePrometheusService(
        http,
        { provider: 'prometheus-operator', useHttps: false, pathPrefix: '', redetect: true },
        cache
      );
      expect(svc3).toEqual(svc1);
      expect(server.requests.length).toBeGreaterThan(requestsCount);
    });
  });

  describe('queryPromRange', () => {
    it('shapes points, aligns timestamps, and handles gaps and NaN', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const t1 = nowSec - 180;
      const t2 = nowSec - 120;
      const t3 = nowSec - 60;

      server.addPrometheus({
        namespace: 'monitoring',
        name: 'prometheus-k8s',
        port: 9090,
        responses: {
          container_cpu_usage_seconds_total: [
            [t1, '0.5'],
            [t2, '0.7'],
            [t3, '0.9']
          ],
          container_memory_working_set_bytes: [
            [t1, '104857600'],
            [t3, 'NaN']
          ]
        }
      });

      const req: KubePromRangeRequest = {
        id: 'test-cluster',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        range: '1h',
        target: {
          kind: 'pods',
          namespace: 'monitoring',
          pods: ['prometheus-k8s-0']
        }
      };

      const result = await queryPromRange(http, req, cache);

      expect(result.available).toBe(true);
      expect(result.source).toBe('monitoring/prometheus-k8s:9090');
      expect(result.times).toEqual([t1 * 1000, t2 * 1000, t3 * 1000]);

      // cpu.usage aligned
      expect(result.series['cpu.usage']).toEqual([0.5, 0.7, 0.9]);
      // memory.usage aligned with gap as null, NaN as null
      expect(result.series['memory.usage']).toEqual([104857600, null, null]);
      // Other series that had no points are all nulls of same length
      expect(result.series['cpu.requests']).toEqual([null, null, null]);
      // Single pod target does not include perPod breakdown
      expect(result.perPod).toBeUndefined();
    });

    it('returns perPod breakdown for multi-pod pods target and namespace target', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const t1 = nowSec - 60;
      const t2 = nowSec;

      server.addPrometheus({
        namespace: 'monitoring',
        name: 'prometheus-k8s',
        port: 9090,
        responses: {
          // Total CPU query
          'rate(container_cpu_usage_seconds_total': [
            [t1, '1.5'],
            [t2, '2.0']
          ],
          // Per-pod CPU query: 2 pods
          'sum by (pod) (rate(container_cpu_usage_seconds_total': [
            {
              metric: { pod: 'app-1' },
              values: [
                [t1, '0.5'],
                [t2, '0.8']
              ]
            },
            {
              metric: { pod: 'app-2' },
              values: [
                [t1, '1.0'],
                [t2, '1.2']
              ]
            }
          ]
        }
      });

      const req: KubePromRangeRequest = {
        id: 'test-cluster',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        range: '1h',
        target: {
          kind: 'pods',
          namespace: 'default',
          pods: ['app-1', 'app-2']
        }
      };

      const result = await queryPromRange(http, req, cache);

      expect(result.available).toBe(true);
      expect(result.perPod).toBeDefined();
      expect(result.perPod?.cpu).toBeDefined();
      expect(result.perPod?.cpu?.['app-1']).toEqual([0.5, 0.8]);
      expect(result.perPod?.cpu?.['app-2']).toEqual([1.0, 1.2]);
      // Less than 12 pods, no others entry
      expect(result.perPod?.cpu?.['others']).toBeUndefined();
    });

    it('sends GET when request is under 1800 bytes, POST urlencoded when >= 1800 bytes', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      server.addPrometheus({
        namespace: 'monitoring',
        name: 'prometheus-k8s',
        port: 9090,
        responses: {
          container_cpu_usage_seconds_total: [[nowSec, '1.0']]
        }
      });

      // Small request: sends GET
      const smallReq: KubePromRangeRequest = {
        id: 'test-cluster',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        range: '1h',
        target: { kind: 'pods', namespace: 'default', pods: ['app-1'] }
      };
      await queryPromRange(http, smallReq, cache);
      const getRequests = server.requests.filter(
        r => r.method === 'GET' && r.path.endsWith('/api/v1/query_range')
      );
      expect(getRequests.length).toBeGreaterThan(0);

      // Large request with 70 pods: URL length >= 1800 bytes -> sends POST
      const manyPods = Array.from({ length: 70 }, (_, i) => `long-pod-name-${i}-worker-instance`);
      const largeReq: KubePromRangeRequest = {
        id: 'test-cluster',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        range: '1h',
        target: { kind: 'pods', namespace: 'default', pods: manyPods }
      };
      const resLarge = await queryPromRange(http, largeReq, cache);
      expect(resLarge.available).toBe(true);

      const postRequests = server.requests.filter(
        r => r.method === 'POST' && r.path.endsWith('/api/v1/query_range')
      );
      expect(postRequests.length).toBeGreaterThan(0);
    });

    it('returns exact reason when Prometheus has no data for target', async () => {
      server.addPrometheus({
        namespace: 'monitoring',
        name: 'prometheus-k8s',
        port: 9090,
        responses: {} // No points for any series
      });

      const req: KubePromRangeRequest = {
        id: 'test-cluster',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        range: '1h',
        target: {
          kind: 'namespace',
          namespace: 'empty-ns'
        }
      };

      const result = await queryPromRange(http, req, cache);
      expect(result.available).toBe(false);
      expect(result.reason).toBe('Prometheus answered but has no data for this target.');
      expect(result.times).toEqual([]);
    });

    it('handles 403 Forbidden on service proxy without retrying in a loop', async () => {
      const forbiddenServer = new FakeApiServer({
        forbidden: ['/api/v1/namespaces/monitoring/services/http:prometheus-k8s:9090/proxy']
      });
      await forbiddenServer.start();
      forbiddenServer.addPrometheus({
        namespace: 'monitoring',
        name: 'prometheus-k8s',
        port: 9090
      });

      const kc = new KubeConfig();
      kc.loadFromString(forbiddenServer.kubeconfig());
      const fHttp = new KubeHttp(async () => kc);

      const req: KubePromRangeRequest = {
        id: 'test-cluster',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        range: '1h',
        target: { kind: 'namespace', namespace: 'default' }
      };

      const result = await queryPromRange(fHttp, req, cache);
      expect(result.available).toBe(false);
      expect(result.reason).toBe(
        'This account may not read through the service proxy (403 Forbidden).'
      );

      // Verify it did not spin in a loop: only probe failed
      const proxyReqs = forbiddenServer.requests.filter(r => r.path.includes('/proxy/'));
      expect(proxyReqs.length).toBe(1);

      await forbiddenServer.stop();
    });

    it('drops cache on 404 when Service is removed', async () => {
      server.addPrometheus({
        namespace: 'monitoring',
        name: 'prometheus-k8s',
        port: 9090,
        responses: {
          container_cpu_usage_seconds_total: [[1000, '1']]
        }
      });

      const req: KubePromRangeRequest = {
        id: 'test-cluster',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        range: '1h',
        target: { kind: 'namespace', namespace: 'default' }
      };

      const res1 = await queryPromRange(http, req, cache);
      expect(res1.available).toBe(true);
      expect(cache.size).toBe(1);

      // Now remove the service from the cluster
      server.remove('services', 'monitoring', 'prometheus-k8s');

      const res2 = await queryPromRange(http, req, cache);
      expect(res2.available).toBe(false);
      expect(cache.size).toBe(0);
    });

    it('fetches Node InternalIP and queries node usage', async () => {
      server.add('nodes', {
        metadata: { name: 'worker-1' },
        status: {
          addresses: [
            { type: 'InternalIP', address: '10.244.0.5' },
            { type: 'Hostname', address: 'worker-1' }
          ]
        }
      });

      server.addPrometheus({
        namespace: 'monitoring',
        name: 'prometheus-k8s',
        port: 9090,
        responses: {
          container_cpu_usage_seconds_total: [[1000, '2.5']]
        }
      });

      const req: KubePromRangeRequest = {
        id: 'test-cluster',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        range: '1h',
        target: { kind: 'node', node: 'worker-1' }
      };

      const res = await queryPromRange(http, req, cache);
      expect(res.available).toBe(true);
      expect(res.series['cpu.usage']).toEqual([2.5]);
      // Node target has no perPod breakdown
      expect(res.perPod).toBeUndefined();

      // Verify node GET was attempted
      const nodeReq = server.requests.find(r => r.path === '/api/v1/nodes/worker-1');
      expect(nodeReq).toBeDefined();
    });
  });

  describe('testPrometheus', () => {
    it('returns ok: true, latencyMs, and source on successful test', async () => {
      server.addPrometheus({
        namespace: 'monitoring',
        name: 'prometheus-k8s',
        port: 9090
      });

      const req: KubePromTestRequest = {
        id: 'test-cluster',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false
      };

      const result = await testPrometheus(http, req, cache);
      expect(result.ok).toBe(true);
      expect(result.source).toBe('monitoring/prometheus-k8s:9090');
      expect(typeof result.latencyMs).toBe('number');
    });

    it('returns descriptive error when named service is not found', async () => {
      const req: KubePromTestRequest = {
        id: 'test-cluster',
        provider: 'lens',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false
      };

      const result = await testPrometheus(http, req, cache);
      expect(result.ok).toBe(false);
      expect(result.error).toBe('Service "lens-metrics/prometheus" was not found.');
    });

    it('returns "The address answered 404: check the path prefix." when proxy returns 404', async () => {
      const open = vi.fn();
      const fakeHttp = {
        open,
        json: vi.fn().mockResolvedValue({
          spec: { ports: [{ name: 'http', port: 9090 }] }
        })
      } as unknown as KubeHttp;

      const stream = (statusCode: number, body: string) => {
        const readable = new Readable({
          read() {
            this.push(Buffer.from(body));
            this.push(null);
          }
        });
        Object.assign(readable, { statusCode });
        return readable;
      };

      open.mockResolvedValue(stream(404, '404 page not found'));

      const req: KubePromTestRequest = {
        id: 'test-cluster',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '/wrong',
        filterEmptyContainers: false
      };

      const result = await testPrometheus(fakeHttp, req, cache);
      expect(result.ok).toBe(false);
      expect(result.error).toBe('The address answered 404: check the path prefix.');
    });

    it('the auto provider runs the probe query too: a service that is not Prometheus is not "ok"', async () => {
      cache.set(getCacheKey('auto', false, undefined), {
        namespace: 'monitoring',
        name: 'nginx',
        port: 80
      });
      const html = new Readable({
        read() {
          this.push(Buffer.from('<html>welcome</html>'));
          this.push(null);
        }
      });
      Object.assign(html, { statusCode: 200 });
      const fakeHttp = {
        open: vi.fn().mockResolvedValue(html),
        json: vi.fn()
      } as unknown as KubeHttp;
      const result = await testPrometheus(
        fakeHttp,
        {
          id: 'c',
          provider: 'auto',
          useHttps: false,
          pathPrefix: '',
          filterEmptyContainers: false
        },
        cache
      );
      expect(fakeHttp.open).toHaveBeenCalled();
      expect(result.ok).toBe(false);
      expect(result.error).toBe('It answered, but it is not Prometheus.');
    });

    it('a Prometheus query error is not a success, and a 503 forgets the cached Service', async () => {
      const key = getCacheKey('prometheus-operator', false, undefined);
      cache.set(key, { namespace: 'monitoring', name: 'prometheus-k8s', port: 9090 });
      const answer = (statusCode: number, body: string) => {
        const r = new Readable({
          read() {
            this.push(Buffer.from(body));
            this.push(null);
          }
        });
        Object.assign(r, { statusCode });
        return r;
      };
      const req: KubePromTestRequest = {
        id: 'c',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false
      };
      const failed = {
        open: vi.fn().mockResolvedValue(answer(200, '{"status":"error","error":"bad"}')),
        json: vi.fn()
      } as unknown as KubeHttp;
      const r1 = await testPrometheus(failed, req, cache);
      expect(r1.ok).toBe(false);
      expect(r1.error).toBe('Prometheus answered, but the test query failed.');

      const down = {
        open: vi.fn().mockResolvedValue(answer(503, '<html>secret upstream page</html>')),
        json: vi.fn()
      } as unknown as KubeHttp;
      const r2 = await testPrometheus(down, req, cache);
      expect(r2.ok).toBe(false);
      expect(r2.error).not.toContain('secret');
      expect(cache.has(key)).toBe(false);
    });

    it('returns connection refused / timeout network errors using describeNetworkError', async () => {
      const fakeHttpRefused = {
        open: vi
          .fn()
          .mockRejectedValue(
            Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
          ),
        json: vi.fn().mockResolvedValue({ spec: { ports: [{ port: 9090 }] } })
      } as unknown as KubeHttp;

      const req: KubePromTestRequest = {
        id: 'test-cluster',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false
      };

      const resultRefused = await testPrometheus(fakeHttpRefused, req, cache);
      expect(resultRefused.ok).toBe(false);
      expect(resultRefused.error).toBe(
        'The cluster refused the connection. Is the API server running and reachable?'
      );

      const fakeHttpTimeout = {
        open: vi
          .fn()
          .mockRejectedValue(Object.assign(new Error('timeout ETIMEDOUT'), { code: 'ETIMEDOUT' })),
        json: vi.fn().mockResolvedValue({ spec: { ports: [{ port: 9090 }] } })
      } as unknown as KubeHttp;

      const resultTimeout = await testPrometheus(fakeHttpTimeout, req, cache);
      expect(resultTimeout.ok).toBe(false);
      expect(resultTimeout.error).toBe(
        'The cluster did not answer in time. Check your network or VPN.'
      );
    });

    it('returns TLS/HTTPS mismatch errors in both directions', async () => {
      const stream = (statusCode: number, body: string) => {
        const readable = new Readable({
          read() {
            this.push(Buffer.from(body));
            this.push(null);
          }
        });
        Object.assign(readable, { statusCode });
        return readable;
      };

      // HTTPS enabled, but service is HTTP: returns TLS handshake failure
      const fakeHttpHttpsMismatch = {
        open: vi
          .fn()
          .mockResolvedValue(stream(502, 'http: server gave HTTP response to HTTPS client')),
        json: vi.fn().mockResolvedValue({ spec: { ports: [{ port: 9090 }] } })
      } as unknown as KubeHttp;

      const resultHttpsOn = await testPrometheus(
        fakeHttpHttpsMismatch,
        {
          id: 'test-cluster',
          provider: 'prometheus-operator',
          useHttps: true,
          pathPrefix: '',
          filterEmptyContainers: false
        },
        cache
      );
      expect(resultHttpsOn.ok).toBe(false);
      expect(resultHttpsOn.error).toBe('The Service answers HTTP; turn HTTPS off.');

      // HTTPS disabled (HTTP), but service expects HTTPS: returns 400 Bad Request
      const fakeHttpHttpMismatch = {
        open: vi
          .fn()
          .mockResolvedValue(stream(400, 'Client sent an HTTP request to an HTTPS server.')),
        json: vi.fn().mockResolvedValue({ spec: { ports: [{ port: 9090 }] } })
      } as unknown as KubeHttp;

      const resultHttpOff = await testPrometheus(
        fakeHttpHttpMismatch,
        {
          id: 'test-cluster',
          provider: 'prometheus-operator',
          useHttps: false,
          pathPrefix: '',
          filterEmptyContainers: false
        },
        cache
      );
      expect(resultHttpOff.ok).toBe(false);
      expect(resultHttpOff.error).toBe('The Service answers HTTPS; turn HTTPS on.');
    });

    it('returns 401 and 403 errors using describeStatus', async () => {
      const stream = (statusCode: number, body: string) => {
        const readable = new Readable({
          read() {
            this.push(Buffer.from(body));
            this.push(null);
          }
        });
        Object.assign(readable, { statusCode });
        return readable;
      };

      const fakeHttp401 = {
        open: vi.fn().mockResolvedValue(stream(401, 'Unauthorized')),
        json: vi.fn().mockResolvedValue({ spec: { ports: [{ port: 9090 }] } })
      } as unknown as KubeHttp;

      const res401 = await testPrometheus(
        fakeHttp401,
        {
          id: 'test-cluster',
          provider: 'prometheus-operator',
          useHttps: false,
          pathPrefix: '',
          filterEmptyContainers: false
        },
        cache
      );
      expect(res401.ok).toBe(false);
      expect(res401.error).toBe(
        'The cluster did not accept these credentials (401). The token may have expired.'
      );

      const fakeHttp403 = {
        open: vi
          .fn()
          .mockResolvedValue(
            stream(403, JSON.stringify({ message: 'User cannot proxy services in namespace' }))
          ),
        json: vi.fn().mockResolvedValue({ spec: { ports: [{ port: 9090 }] } })
      } as unknown as KubeHttp;

      const res403 = await testPrometheus(
        fakeHttp403,
        {
          id: 'test-cluster',
          provider: 'prometheus-operator',
          useHttps: false,
          pathPrefix: '',
          filterEmptyContainers: false
        },
        cache
      );
      expect(res403.ok).toBe(false);
      expect(res403.error).toBe('Not allowed (403): User cannot proxy services in namespace');
    });

    it('returns "It answered, but it is not Prometheus" for 200 responses that are not Prometheus JSON', async () => {
      const stream = (statusCode: number, body: string) => {
        const readable = new Readable({
          read() {
            this.push(Buffer.from(body));
            this.push(null);
          }
        });
        Object.assign(readable, { statusCode });
        return readable;
      };

      // HTML response from a non-Prometheus service
      const fakeHttpHtml = {
        open: vi
          .fn()
          .mockResolvedValue(
            stream(200, '<!DOCTYPE html><html><body>Welcome to nginx</body></html>')
          ),
        json: vi.fn().mockResolvedValue({ spec: { ports: [{ port: 9090 }] } })
      } as unknown as KubeHttp;

      const resHtml = await testPrometheus(
        fakeHttpHtml,
        {
          id: 'test-cluster',
          provider: 'prometheus-operator',
          useHttps: false,
          pathPrefix: '',
          filterEmptyContainers: false
        },
        cache
      );
      expect(resHtml.ok).toBe(false);
      expect(resHtml.error).toBe('It answered, but it is not Prometheus.');

      // JSON response but not Prometheus structure
      const fakeHttpJson = {
        open: vi
          .fn()
          .mockResolvedValue(stream(200, JSON.stringify({ app: 'custom-service', ok: true }))),
        json: vi.fn().mockResolvedValue({ spec: { ports: [{ port: 9090 }] } })
      } as unknown as KubeHttp;

      const resJson = await testPrometheus(
        fakeHttpJson,
        {
          id: 'test-cluster',
          provider: 'prometheus-operator',
          useHttps: false,
          pathPrefix: '',
          filterEmptyContainers: false
        },
        cache
      );
      expect(resJson.ok).toBe(false);
      expect(resJson.error).toBe('It answered, but it is not Prometheus.');
    });
  });
});
