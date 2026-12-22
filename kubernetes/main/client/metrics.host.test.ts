import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { KubeClient } from './KubeClient';
import { FakeApiServer } from '../testing/fakeApiServer';

let server: FakeApiServer;
let client: KubeClient;
const metrics = 'metrics.k8s.io';

beforeEach(async () => {
  server = new FakeApiServer();
  await server.start();
  client = new KubeClient({ kubeconfig: server.kubeconfig() });
});
afterEach(async () => {
  client.close();
  await server.stop();
});

describe('metrics', () => {
  it('adds up the containers of a pod', async () => {
    server.add(
      'pods',
      {
        metadata: { name: 'web-1', namespace: 'shop' },
        containers: [
          { name: 'app', usage: { cpu: '200m', memory: '100Mi' } },
          { name: 'proxy', usage: { cpu: '1500000n', memory: '28Mi' } }
        ]
      },
      metrics
    );
    const result = await client.metrics('pods');
    expect(result).toMatchObject({ kind: 'pods', available: true });
    expect(result.rows).toEqual([
      {
        namespace: 'shop',
        name: 'web-1',
        cpuMilli: 202,
        memoryBytes: 128 * 2 ** 20,
        containers: [
          { name: 'app', cpuMilli: 200, memoryBytes: 100 * 2 ** 20 },
          { name: 'proxy', cpuMilli: 2, memoryBytes: 28 * 2 ** 20 }
        ]
      }
    ]);
  });

  it('reads one namespace', async () => {
    server.add('pods', { metadata: { name: 'a', namespace: 'one' }, containers: [] }, metrics);
    server.add('pods', { metadata: { name: 'b', namespace: 'two' }, containers: [] }, metrics);
    const result = await client.metrics('pods', 'two');
    expect(result.rows.map(r => r.name)).toEqual(['b']);
  });

  it('gives a node’s use with what it can allocate', async () => {
    server.add('nodes', {
      metadata: { name: 'n1' },
      status: { allocatable: { cpu: '4', memory: '8Gi' } }
    });
    server.add('nodes', { metadata: { name: 'n1' }, usage: { cpu: '1', memory: '2Gi' } }, metrics);
    const result = await client.metrics('nodes');
    expect(result.rows).toEqual([
      {
        name: 'n1',
        cpuMilli: 1000,
        memoryBytes: 2 * 2 ** 30,
        allocatable: { cpuMilli: 4000, memoryBytes: 8 * 2 ** 30 }
      }
    ]);
  });

  it('says there is no metrics-server instead of failing', async () => {
    const bare = new FakeApiServer({ forbidden: [] });
    await bare.start();
    // A cluster that does not serve the metrics API at all.
    bare.resources.splice(
      0,
      bare.resources.length,
      ...bare.resources.filter(r => r.group !== metrics)
    );
    const c = new KubeClient({ kubeconfig: bare.kubeconfig() });
    const result = await c.metrics('pods');
    expect(result).toMatchObject({ available: false, rows: [] });
    expect(result.reason).toContain('no metrics-server');
    c.close();
    await bare.stop();
  });

  it('says so when the account may not read metrics', async () => {
    const closed = new FakeApiServer({ forbidden: ['/apis/metrics.k8s.io'] });
    await closed.start();
    const c = new KubeClient({ kubeconfig: closed.kubeconfig() });
    const result = await c.metrics('nodes');
    expect(result).toMatchObject({ available: false });
    expect(result.reason).toContain('may not read metrics');
    c.close();
    await closed.stop();
  });

  it('refuses a kind it does not know, and a bad namespace', async () => {
    await expect(client.metrics('secrets' as 'pods')).rejects.toThrow(/pods or nodes/);
    await expect(client.metrics('pods', 'Bad Name')).rejects.toThrow(/not a namespace/);
  });
});
