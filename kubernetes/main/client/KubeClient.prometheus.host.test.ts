import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FakeApiServer } from '../testing/fakeApiServer';
import { KubeClient } from './KubeClient';

describe('KubeClient Prometheus integration', () => {
  let server: FakeApiServer;
  let client: KubeClient;

  beforeEach(async () => {
    server = new FakeApiServer();
    await server.start();
    client = new KubeClient({ kubeconfig: server.kubeconfig() });
  });

  afterEach(async () => {
    client.close();
    await server.stop();
  });

  it('queries pod range metrics through the service proxy', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const t1 = nowSec - 60;
    const t2 = nowSec;

    server.addPrometheus({
      namespace: 'monitoring',
      name: 'prometheus-k8s',
      port: 9090,
      responses: {
        container_cpu_usage_seconds_total: [
          [t1, '0.25'],
          [t2, '0.35']
        ],
        kube_pod_container_resource_requests: [
          [t1, '0.5'],
          [t2, '0.5']
        ],
        container_memory_working_set_bytes: [
          [t1, '50000000'],
          [t2, '55000000']
        ]
      }
    });

    const result = await client.promRange({
      id: 'cluster-1',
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
    });

    expect(result.available).toBe(true);
    expect(result.source).toBe('monitoring/prometheus-k8s:9090');
    expect(result.times).toEqual([t1 * 1000, t2 * 1000]);
    expect(result.series['cpu.usage']).toEqual([0.25, 0.35]);
    expect(result.series['cpu.requests']).toEqual([0.5, 0.5]);
    expect(result.series['memory.usage']).toEqual([50000000, 55000000]);

    // Assert that the FakeApiServer logged the proxy requests
    const proxyRequests = server.requests.filter(r => r.path.includes('/proxy/'));
    expect(proxyRequests.length).toBeGreaterThan(0);
    expect(proxyRequests[0].path).toContain(
      '/api/v1/namespaces/monitoring/services/http:prometheus-k8s:9090/proxy/'
    );
  });

  it('queries node range metrics including allocatable', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const t1 = nowSec - 60;

    server.addPrometheus({
      namespace: 'monitoring',
      name: 'prometheus-server',
      port: 80,
      responses: {
        node_cpu_seconds_total: [[t1, '2.0']],
        kube_node_status_allocatable: [[t1, '4.0']],
        node_memory_MemTotal_bytes: [[t1, '8589934592']]
      }
    });

    const result = await client.promRange({
      id: 'cluster-1',
      provider: 'helm',
      useHttps: false,
      pathPrefix: '',
      filterEmptyContainers: false,
      range: '1h',
      target: {
        kind: 'node',
        node: 'worker-node-1'
      }
    });

    expect(result.available).toBe(true);
    expect(result.source).toBe('monitoring/prometheus-server:80');
    expect(result.series['cpu.usage']).toEqual([2.0]);
    expect(result.series['cpu.allocatable']).toEqual([4.0]);
    expect(result.usageBasis).toMatchObject({ cpu: 'node' });
  });

  it('says a node figure is only its containers when node-exporter has nothing (UAT K-12)', async () => {
    const t1 = Math.floor(Date.now() / 1000) - 60;
    server.addPrometheus({
      namespace: 'monitoring',
      name: 'prometheus-server',
      port: 80,
      responses: {
        container_cpu_usage_seconds_total: [[t1, '0.4']],
        container_memory_working_set_bytes: [[t1, '678428672']]
      }
    });

    const result = await client.promRange({
      id: 'cluster-1',
      provider: 'helm',
      useHttps: false,
      pathPrefix: '',
      filterEmptyContainers: false,
      range: '1h',
      target: { kind: 'node', node: 'worker-node-1' }
    });

    expect(result.series['cpu.usage']).toEqual([0.4]);
    expect(result.usageBasis).toEqual({ cpu: 'containers', memory: 'containers' });
  });

  it('tests Prometheus connectivity via promTest', async () => {
    server.addPrometheus({
      namespace: 'monitoring',
      name: 'prometheus-k8s',
      port: 9090
    });

    const result = await client.promTest({
      id: 'cluster-1',
      provider: 'prometheus-operator',
      useHttps: false,
      pathPrefix: '',
      filterEmptyContainers: false
    });

    expect(result.ok).toBe(true);
    expect(result.source).toBe('monitoring/prometheus-k8s:9090');
    expect(typeof result.latencyMs).toBe('number');
  });

  it('reports failure in promTest when provider does not exist', async () => {
    const result = await client.promTest({
      id: 'cluster-1',
      provider: 'lens',
      useHttps: false,
      pathPrefix: '',
      filterEmptyContainers: false
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe('Service "lens-metrics/prometheus" was not found.');
  });

  it('redetect option in promTest bypasses cached service', async () => {
    server.addPrometheus({
      namespace: 'monitoring',
      name: 'prometheus-k8s',
      port: 9090
    });

    const res1 = await client.promTest({
      id: 'cluster-1',
      provider: 'prometheus-operator',
      useHttps: false,
      pathPrefix: '',
      filterEmptyContainers: false
    });
    expect(res1.ok).toBe(true);
    const reqsBefore = server.requests.length;

    const res2 = await client.promTest({
      id: 'cluster-1',
      provider: 'prometheus-operator',
      useHttps: false,
      pathPrefix: '',
      filterEmptyContainers: false,
      redetect: true
    });
    expect(res2.ok).toBe(true);
    expect(server.requests.length).toBeGreaterThan(reqsBefore);
  });

  it('refuses hostile names before making network requests', async () => {
    const beforeCount = server.requests.length;

    await expect(
      client.promRange({
        id: 'cluster-1',
        provider: 'prometheus-operator',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        range: '1h',
        target: {
          kind: 'pods',
          namespace: 'evil"ns',
          pods: ['pod-1']
        }
      })
    ).rejects.toThrow(/not a valid namespace/);

    expect(server.requests.length).toBe(beforeCount);
  });

  it('asks for a window of whole steps that ends on now, from an hour to two months, with a rate window as long as the step', async () => {
    server.addPrometheus({
      namespace: 'monitoring',
      name: 'prometheus-k8s',
      port: 9090,
      responses: { container_cpu_usage_seconds_total: [[Math.floor(Date.now() / 1000), '0.2']] }
    });
    const base = {
      id: 'cluster-1',
      provider: 'prometheus-operator' as const,
      useHttps: false,
      pathPrefix: '',
      filterEmptyContainers: false,
      target: { kind: 'pods' as const, namespace: 'shop', pods: ['web-1'] }
    };

    for (const [range, step] of [
      ['1h', 60],
      ['1w', 10080],
      ['2mo', 86400]
    ] as const) {
      server.requests.length = 0;
      await client.promRange({ ...base, range });
      const asked = server.requests.find(
        r => r.path.endsWith('/api/v1/query_range') && r.query.query?.includes('rate(')
      );
      const start = Number(asked?.query.start);
      const end = Number(asked?.query.end);
      expect(Number(asked?.query.step)).toBe(step);
      expect((end - start) % step).toBe(0);
      expect(Math.abs(Date.now() / 1000 - end)).toBeLessThan(10);
      // Beyond five minutes a step is long: the rate averages over the step, not over five minutes of it.
      if (step > 300) expect(asked?.query.query).toContain(`[${step}s]`);
      else expect(asked?.query.query).toContain('[5m]');
    }
  });
});
