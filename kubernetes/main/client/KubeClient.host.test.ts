import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import type { KubeWatchEvent } from '@ext/kubernetes/shared/types';
import { KubeClient, type WatchSignal } from './KubeClient';
import { FakeApiServer } from '../testing/fakeApiServer';
import type { PluginRunner } from './execCredential';

/** The `last-applied-configuration` annotation of an object, which can hold a copy of a Secret. */
function lastApplied(object: { metadata?: unknown } | undefined): string | undefined {
  const metadata = object?.metadata as { annotations?: Record<string, string> } | undefined;
  return metadata?.annotations?.['kubectl.kubernetes.io/last-applied-configuration'];
}

let server: FakeApiServer;
let client: KubeClient | undefined;

async function start(options: ConstructorParameters<typeof FakeApiServer>[0] = {}, user?: string) {
  server = new FakeApiServer(options);
  await server.start();
  client = new KubeClient({ kubeconfig: server.kubeconfig(user) });
  return client;
}

const pod = (name: string, namespace = 'payments', extra: Record<string, unknown> = {}) => ({
  metadata: { name, namespace },
  ...extra
});

afterEach(async () => {
  client?.close();
  client = undefined;
  await server?.stop();
});

describe('connect', () => {
  it('walks the steps and reports the server, who you are and what you may do', async () => {
    const c = await start({ token: 't0ken' }, 'token: t0ken');
    const result = await c.connect();
    expect(result.ok).toBe(true);
    expect(result.steps.map(s => [s.id, s.state])).toEqual([
      ['config', 'ok'],
      ['plugin', 'skipped'],
      ['api', 'ok'],
      ['identity', 'ok'],
      ['permissions', 'ok']
    ]);
    expect(result).toMatchObject({
      serverVersion: 'v1.30.4-fake',
      identity: 'fake-user',
      canListNamespaces: true
    });
  });

  it('says why when the cluster does not accept the credentials', async () => {
    const c = await start({ token: 'right' }, 'token: wrong');
    const result = await c.connect();
    expect(result.ok).toBe(false);
    expect(result.steps.at(-1)).toMatchObject({ id: 'api', state: 'error' });
    expect(result.steps.at(-1)!.detail).toMatch(/did not accept these credentials/);
  });

  it('treats a 403 on namespaces as limited access, not a failed connection', async () => {
    const c = await start({ forbidden: ['/api/v1/namespaces'] });
    const result = await c.connect();
    expect(result.ok).toBe(true);
    expect(result.canListNamespaces).toBe(false);
    expect(result.steps.at(-1)).toMatchObject({ id: 'permissions', state: 'warn' });
  });

  it('names an unreachable server in plain words', async () => {
    const dead = new FakeApiServer();
    await dead.start();
    const kubeconfig = dead.kubeconfig();
    await dead.stop();
    server = new FakeApiServer();
    client = new KubeClient({ kubeconfig });
    const result = await client.connect();
    expect(result.ok).toBe(false);
    expect(result.steps.at(-1)!.detail).toMatch(/refused the connection/);
  });
});

describe('credential plugins', () => {
  const pluginUser = `exec:\n  command: fake-auth\n  args: [get-token]\n  apiVersion: client.authentication.k8s.io/v1`;

  it('runs the plugin itself, hands the cluster its token, and never lets client-node see the exec stanza', async () => {
    server = new FakeApiServer({ token: 'from-plugin' });
    await server.start();
    const calls: string[] = [];
    const runPlugin: PluginRunner = async (stanza, clusterServer) => {
      calls.push(`${stanza.command} ${stanza.args?.join(' ')} @ ${clusterServer}`);
      return { token: 'from-plugin', expiresAt: Date.now() + 3_600_000 };
    };
    client = new KubeClient({ kubeconfig: server.kubeconfig(pluginUser), runPlugin });
    const result = await client.connect();
    expect(result.ok).toBe(true);
    expect(result.steps[1]).toMatchObject({ id: 'plugin', state: 'ok' });
    expect(calls).toEqual([`fake-auth get-token @ ${server.url}`]);
    expect(server.requests.every(r => r.authorization === 'Bearer from-plugin')).toBe(true);
  });

  it('asks the plugin again only once its credential is about to lapse', async () => {
    server = new FakeApiServer({ token: 'tok' });
    await server.start();
    let now = 1_000_000;
    let runs = 0;
    const runPlugin: PluginRunner = async () => {
      runs += 1;
      return { token: 'tok', expiresAt: now + 120_000 };
    };
    client = new KubeClient({
      kubeconfig: server.kubeconfig(pluginUser),
      runPlugin,
      now: () => now
    });
    await client.discover();
    await client.discover(true);
    expect(runs).toBe(1);
    now += 90_000; // inside the 60 s renewal window
    await client.discover(true);
    expect(runs).toBe(2);
  });

  it('reports a plugin that fails as a failed step, with its reason', async () => {
    server = new FakeApiServer();
    await server.start();
    const runPlugin: PluginRunner = async () => {
      throw new Error('The credential plugin could not run. fake-auth was not found.');
    };
    client = new KubeClient({ kubeconfig: server.kubeconfig(pluginUser), runPlugin });
    const result = await client.connect();
    expect(result.ok).toBe(false);
    expect(result.steps.at(-1)).toMatchObject({ id: 'plugin', state: 'error' });
  });
});

describe('discovery', () => {
  it('finds every kind, custom resources included, without subresources', async () => {
    const c = await start();
    const found = await c.discover();
    const names = found.map(r => `${r.group || 'core'}/${r.resource}`);
    expect(names).toContain('core/pods');
    expect(names).toContain('apps/deployments');
    expect(names).toContain('example.com/widgets');
    expect(names.some(n => n.includes('/status'))).toBe(false);
    expect(found.find(r => r.resource === 'pods')).toMatchObject({
      kind: 'Pod',
      namespaced: true,
      shortNames: ['po']
    });
    expect(found.find(r => r.resource === 'nodes')!.namespaced).toBe(false);
  });

  it('survives an aggregated API that is down', async () => {
    const c = await start({ brokenGroups: ['example.com'] });
    const names = (await c.discover()).map(r => r.resource);
    expect(names).toContain('pods');
    expect(names).not.toContain('widgets');
  });

  it('asks again for a group that timed out, so one slow answer does not leave the tree partial', async () => {
    server = new FakeApiServer({ flakyGroups: { 'example.com': 2 } });
    await server.start();
    client = new KubeClient({ kubeconfig: server.kubeconfig(), discoveryRetryMs: [0, 0] });
    expect((await client.discover()).map(r => r.resource)).toContain('widgets');
  });

  it('believes a read that is still missing a group for 30 seconds only', async () => {
    server = new FakeApiServer({ flakyGroups: { 'example.com': 3 } });
    await server.start();
    let now = 1_000;
    client = new KubeClient({
      kubeconfig: server.kubeconfig(),
      discoveryRetryMs: [0, 0],
      now: () => now
    });
    expect((await client.discover()).map(r => r.resource)).not.toContain('widgets');
    const before = server.requests.length;
    await client.discover();
    expect(server.requests.length).toBe(before);
    now += 31_000;
    expect((await client.discover()).map(r => r.resource)).toContain('widgets');
  });

  it('shares one read between callers that ask together, and keeps what it knew when asking again fails (review)', async () => {
    server = new FakeApiServer({ flakyGroups: { 'example.com': 3 } });
    await server.start();
    let now = 1_000;
    client = new KubeClient({
      kubeconfig: server.kubeconfig(),
      discoveryRetryMs: [0, 0],
      now: () => now
    });
    const first = await client.discover();
    expect(first.map(r => r.resource)).not.toContain('widgets');

    // Stale: three callers at once make one pass over the API groups.
    now += 31_000;
    const before = server.requests.length;
    const [a, b, c] = await Promise.all([client.discover(), client.discover(), client.discover()]);
    const used = server.requests.length - before;
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(used).toBeLessThan(40);

    // The server stops answering: the tree keeps what it had instead of failing every caller.
    await server.stop();
    now += 31_000;
    expect(await client.discover()).toBe(a);
  });

  it('does not ask again for an aggregated API that answers 503', async () => {
    server = new FakeApiServer({ brokenGroups: ['example.com'] });
    await server.start();
    let now = 1_000;
    client = new KubeClient({ kubeconfig: server.kubeconfig(), now: () => now });
    await client.discover();
    const before = server.requests.length;
    now += 120_000;
    await client.discover();
    expect(server.requests.length).toBe(before);
  });

  it('is cached until asked to refresh', async () => {
    const c = await start();
    await c.discover();
    const before = server.requests.length;
    await c.discover();
    expect(server.requests.length).toBe(before);
    await c.discover(true);
    expect(server.requests.length).toBeGreaterThan(before);
  });
});

describe('list', () => {
  beforeEach(() => undefined);

  it("returns the server's own columns and a ref for every row", async () => {
    const c = await start();
    server.add(
      'pods',
      pod('api-1', 'payments', {
        status: { phase: 'Running', ready: '2/2' },
        spec: { nodeName: 'n1' }
      })
    );
    server.add('pods', pod('api-2', 'checkout'));
    const table = await c.list({ group: '', version: 'v1', resource: 'pods' });
    expect(table.columns.map(col => col.name)).toEqual([
      'Name',
      'Ready',
      'Status',
      'Restarts',
      'Node'
    ]);
    expect(table.columns[4].priority).toBe(1);
    expect(table.rows[0]).toEqual(['api-1', '2/2', 'Running', 0, 'n1']);
    expect(table.refs[1]).toMatchObject({
      group: '',
      version: 'v1',
      resource: 'pods',
      kind: 'Pod',
      namespace: 'checkout',
      name: 'api-2'
    });
    expect(table.refs[0].uid).toBe('uid-pods-api-1');
  });

  it('keeps a row actionable across all namespaces even though the grid has no namespace column', async () => {
    const c = await start();
    server.add('pods', pod('same', 'a'));
    server.add('pods', pod('same', 'b'));
    const table = await c.list({ group: '', version: 'v1', resource: 'pods' });
    expect(table.columns.some(col => col.name === 'Namespace')).toBe(false);
    expect(table.refs.map(r => r.namespace)).toEqual(['a', 'b']);
  });

  it('scopes to one namespace', async () => {
    const c = await start();
    server.add('pods', pod('a1', 'a'));
    server.add('pods', pod('b1', 'b'));
    const table = await c.list({ group: '', version: 'v1', resource: 'pods' }, { namespace: 'b' });
    expect(table.refs.map(r => r.name)).toEqual(['b1']);
    expect(server.requests.at(-1)!.path).toBe('/api/v1/namespaces/b/pods');
  });

  it('pages with continue', async () => {
    const c = await start();
    for (const n of ['p1', 'p2', 'p3']) server.add('pods', pod(n));
    const first = await c.list({ group: '', version: 'v1', resource: 'pods' }, { limit: 2 });
    expect(first.rows).toHaveLength(2);
    expect(first.continue).toBeDefined();
    expect(first.remaining).toBe(1);
    const second = await c.list(
      { group: '', version: 'v1', resource: 'pods' },
      { limit: 2, continue: first.continue }
    );
    expect(second.rows.map(r => r[0])).toEqual(['p3']);
    expect(second.continue).toBeUndefined();
  });

  it('lists a custom resource with no code that knows about it', async () => {
    const c = await start();
    server.add(
      'widgets',
      { metadata: { name: 'w1', namespace: 'x' }, spec: { size: 'xl' } },
      'example.com'
    );
    const table = await c.list({ group: 'example.com', version: 'v1', resource: 'widgets' });
    expect(table.rows).toEqual([['w1', 'xl']]);
  });

  it('refuses a resource the cluster does not serve', async () => {
    const c = await start();
    await expect(c.list({ group: '', version: 'v1', resource: 'unicorns' })).rejects.toThrow(
      /does not serve unicorns/
    );
  });

  it('reports a forbidden list as such', async () => {
    const c = await start({ forbidden: ['/api/v1/secrets'] });
    await expect(c.list({ group: '', version: 'v1', resource: 'secrets' })).rejects.toMatchObject({
      status: 403
    });
  });

  it('puts an unrelated object in each namespace list and not in the others', async () => {
    const c = await start();
    server.add('namespaces', { metadata: { name: 'payments' } });
    expect(await c.namespaces()).toEqual(['payments']);
  });
});

describe('objects and secrets', () => {
  const secret = () => ({
    metadata: {
      name: 'pg',
      namespace: 'payments',
      managedFields: [{ manager: 'kubectl' }],
      annotations: {
        'kubectl.kubernetes.io/last-applied-configuration': '{"data":{"password":"cGFzcw=="}}'
      }
    },
    data: {
      password: Buffer.from('hunter2').toString('base64'),
      user: Buffer.from('app').toString('base64')
    }
  });
  const ref = {
    group: '',
    version: 'v1',
    resource: 'secrets',
    kind: 'Secret',
    namespace: 'payments',
    name: 'pg'
  };

  it('never sends a Secret value out, not even through the last-applied annotation', async () => {
    const c = await start();
    server.add('secrets', secret());
    for (const format of ['yaml', 'json'] as const) {
      const text = await c.objectText(ref, format);
      expect(text).not.toContain('hunter2');
      expect(text).not.toContain(Buffer.from('hunter2').toString('base64'));
      expect(text).not.toContain('cGFzcw==');
      expect(text).not.toContain('managedFields');
      expect(text).toContain('password');
      expect(text).toContain('<redacted>');
    }
  });

  it('redacts Secret values and the last-applied annotation from list pages', async () => {
    const c = await start();
    server.add('secrets', secret());
    const table = await c.list(
      { group: '', version: 'v1', resource: 'secrets' },
      { namespace: 'payments', withObjects: true }
    );
    expect(table.objects).toBeDefined();
    expect(table.objects).toHaveLength(1);
    const obj = table.objects![0];
    const dumped = JSON.stringify(table);
    expect(dumped).not.toContain('hunter2');
    expect(dumped).not.toContain(Buffer.from('hunter2').toString('base64'));
    expect(dumped).not.toContain('cGFzcw==');
    expect(Object.values(obj.data as object).every(v => v === '<redacted>')).toBe(true);
    expect(lastApplied(obj)).toBe('<redacted>');
  });

  it('never contains a Secret value on list with a label or field selector', async () => {
    const c = await start();
    server.add('secrets', {
      ...secret(),
      metadata: { ...secret().metadata, name: 'pg-1', labels: { app: 'db', env: 'prod' } }
    });
    server.add('secrets', {
      ...secret(),
      metadata: { ...secret().metadata, name: 'pg-2', labels: { app: 'web', env: 'dev' } }
    });

    for (const options of [
      { namespace: 'payments', labelSelector: 'app=db', withObjects: true },
      { namespace: 'payments', fieldSelector: 'metadata.name=pg-1', withObjects: true }
    ]) {
      const table = await c.list({ group: '', version: 'v1', resource: 'secrets' }, options);
      expect(table.objects).toBeDefined();
      expect(table.objects).toHaveLength(1);
      expect(table.refs.map(r => r.name)).toEqual(['pg-1']);
      const dumped = JSON.stringify(table);
      expect(dumped).not.toContain('hunter2');
      expect(dumped).not.toContain(Buffer.from('hunter2').toString('base64'));
      expect(dumped).not.toContain('cGFzcw==');
      const obj = table.objects![0];
      expect(Object.values(obj.data as object).every(v => v === '<redacted>')).toBe(true);
      expect(lastApplied(obj)).toBe('<redacted>');
    }
  });

  it('redacts Secret values and the last-applied annotation from watch events', async () => {
    const c = await start();
    const events: KubeWatchEvent[] = [];
    const watch = await c.watch(
      { group: '', version: 'v1', resource: 'secrets' },
      { namespace: 'payments', withObject: true },
      sig => {
        if (sig.kind === 'events') events.push(...sig.events);
      }
    );
    try {
      for (let i = 0; i < 50 && server.watcherCount === 0; i++) {
        await new Promise(r => setTimeout(r, 10));
      }
      server.publishAdded('secrets', secret());
      for (let i = 0; i < 50 && events.length === 0; i++) {
        await new Promise(r => setTimeout(r, 10));
      }
      expect(events).toHaveLength(1);
      const dumped = JSON.stringify(events);
      expect(dumped).not.toContain('hunter2');
      expect(dumped).not.toContain(Buffer.from('hunter2').toString('base64'));
      expect(dumped).not.toContain('cGFzcw==');
      expect(events[0].object).toBeDefined();
      expect(Object.values(events[0].object?.data as object).every(v => v === '<redacted>')).toBe(
        true
      );
      expect(lastApplied(events[0].object)).toBe('<redacted>');
    } finally {
      watch.stop();
    }
  });

  it('redacts Secret values and the last-applied annotation from object reads', async () => {
    const c = await start();
    server.add('secrets', secret());
    const obj = await c.object(ref);
    const dumped = JSON.stringify(obj);
    expect(dumped).not.toContain('hunter2');
    expect(dumped).not.toContain(Buffer.from('hunter2').toString('base64'));
    expect(dumped).not.toContain('cGFzcw==');
    expect(Object.values(obj.data as object).every(v => v === '<redacted>')).toBe(true);
    expect(lastApplied(obj)).toBe('<redacted>');
  });

  it('reveals one key on request, decoded', async () => {
    const c = await start();
    server.add('secrets', secret());
    expect(await c.revealSecret(ref, 'password')).toBe('hunter2');
    await expect(c.revealSecret(ref, 'nope')).rejects.toThrow(/no key "nope"/);
  });

  it('will not reveal from something that is not a Secret', async () => {
    const c = await start();
    server.add('pods', pod('p'));
    await expect(
      c.revealSecret(
        { group: '', version: 'v1', resource: 'pods', namespace: 'payments', name: 'p' },
        'x'
      )
    ).rejects.toThrow(/not a Secret/);
  });

  it('shows an ordinary object as written, minus managed fields', async () => {
    const c = await start();
    server.add(
      'deployments',
      {
        metadata: { name: 'api', namespace: 'payments', managedFields: [{}] },
        spec: { replicas: 3 }
      },
      'apps'
    );
    const yaml = await c.objectText(
      { group: 'apps', version: 'v1', resource: 'deployments', namespace: 'payments', name: 'api' },
      'yaml'
    );
    expect(yaml).toContain('replicas: 3');
    expect(yaml).not.toContain('managedFields');
  });

  it('returns events about one object', async () => {
    const c = await start();
    server.add('events', {
      metadata: { name: 'e1', namespace: 'payments' },
      involvedObject: { name: 'api-1', kind: 'Pod' }
    });
    server.add('events', {
      metadata: { name: 'e2', namespace: 'payments' },
      involvedObject: { name: 'other', kind: 'Pod' }
    });
    const events = await c.events({
      group: '',
      version: 'v1',
      resource: 'pods',
      kind: 'Pod',
      namespace: 'payments',
      name: 'api-1'
    });
    expect(events.refs.map(r => r.name)).toEqual(['e1']);
  });

  it('filters list by labelSelector', async () => {
    const c = await start();
    server.add('pods', {
      metadata: {
        name: 'p1',
        namespace: 'payments',
        labels: { app: 'web', env: 'prod', canary: 'true' }
      }
    });
    server.add('pods', {
      metadata: { name: 'p2', namespace: 'payments', labels: { app: 'api', env: 'prod' } }
    });
    server.add('pods', {
      metadata: { name: 'p3', namespace: 'payments', labels: { app: 'worker', env: 'staging' } }
    });

    const key = { group: '', version: 'v1', resource: 'pods' };

    // equality a=b
    const eq = await c.list(key, { namespace: 'payments', labelSelector: 'app=web' });
    expect(eq.refs.map(r => r.name)).toEqual(['p1']);

    // inequality a!=b
    const ne = await c.list(key, { namespace: 'payments', labelSelector: 'env!=prod' });
    expect(ne.refs.map(r => r.name)).toEqual(['p3']);

    // existence a
    const exist = await c.list(key, { namespace: 'payments', labelSelector: 'canary' });
    expect(exist.refs.map(r => r.name)).toEqual(['p1']);

    // non-existence !a
    const notExist = await c.list(key, { namespace: 'payments', labelSelector: '!canary' });
    expect(notExist.refs.map(r => r.name)).toEqual(['p2', 'p3']);

    // a in (b,c)
    const inSet = await c.list(key, { namespace: 'payments', labelSelector: 'app in (web, api)' });
    expect(inSet.refs.map(r => r.name)).toEqual(['p1', 'p2']);

    // a notin (b,c)
    const notInSet = await c.list(key, {
      namespace: 'payments',
      labelSelector: 'app notin (web, api)'
    });
    expect(notInSet.refs.map(r => r.name)).toEqual(['p3']);
  });

  it('filters list by fieldSelector', async () => {
    const c = await start();
    server.add('pods', {
      metadata: { name: 'p1', namespace: 'payments' },
      spec: { nodeName: 'node-1' },
      status: { phase: 'Running' }
    });
    server.add('pods', {
      metadata: { name: 'p2', namespace: 'payments' },
      spec: { nodeName: 'node-2' },
      status: { phase: 'Running' }
    });
    server.add('pods', {
      metadata: { name: 'p3', namespace: 'payments' },
      spec: { nodeName: 'node-1' },
      status: { phase: 'Succeeded' }
    });

    const key = { group: '', version: 'v1', resource: 'pods' };

    // spec.nodeName=node-1
    const node1 = await c.list(key, {
      namespace: 'payments',
      fieldSelector: 'spec.nodeName=node-1'
    });
    expect(node1.refs.map(r => r.name)).toEqual(['p1', 'p3']);

    // metadata.name=p2
    const nameP2 = await c.list(key, {
      namespace: 'payments',
      fieldSelector: 'metadata.name=p2'
    });
    expect(nameP2.refs.map(r => r.name)).toEqual(['p2']);

    // status.phase!=Succeeded,spec.nodeName=node-1
    const runningNode1 = await c.list(key, {
      namespace: 'payments',
      fieldSelector: 'status.phase!=Succeeded,spec.nodeName=node-1'
    });
    expect(runningNode1.refs.map(r => r.name)).toEqual(['p1']);
  });
});

describe('watch', () => {
  const key = { group: '', version: 'v1', resource: 'pods' };

  async function collect(
    c: KubeClient,
    options: { namespace?: string; resourceVersion?: string } = {}
  ) {
    const signals: WatchSignal[] = [];
    const handle = await c.watch(key, options, s => signals.push(s));
    const events = () => signals.flatMap(s => (s.kind === 'events' ? s.events : []));
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 100 && !done(); i++) await new Promise(r => setTimeout(r, 20));
      expect(done()).toBe(true);
    };
    return { signals, handle, events, until };
  }

  it('delivers added, modified and deleted rows as a batch, with their identity', async () => {
    const c = await start();
    const w = await collect(c);
    await w.until(() => server.watcherCount === 1);

    server.publishAdded('pods', pod('p1'));
    server.update('pods', 'payments', 'p1', o => {
      o.status = { phase: 'Failed' };
    });
    server.remove('pods', 'payments', 'p1');
    await w.until(() => w.events().length === 3);

    expect(w.events().map(e => [e.type, e.ref.name])).toEqual([
      ['ADDED', 'p1'],
      ['MODIFIED', 'p1'],
      ['DELETED', 'p1']
    ]);
    expect(w.events()[1].row[2]).toBe('Failed');
    // Three events inside one batching window arrive together.
    expect(w.signals.filter(s => s.kind === 'events')).toHaveLength(1);
    w.handle.stop();
  });

  it('only sends events for its namespace', async () => {
    const c = await start();
    const w = await collect(c, { namespace: 'a' });
    await w.until(() => server.watcherCount === 1);
    server.publishAdded('pods', pod('in-b', 'b'));
    server.publishAdded('pods', pod('in-a', 'a'));
    await w.until(() => w.events().length === 1);
    expect(w.events()[0].ref.name).toBe('in-a');
    w.handle.stop();
  });

  it('asks for a reload, and stops, when the server says its version is too old', async () => {
    const c = await start();
    server.goneOnNextWatch = true;
    const w = await collect(c, { resourceVersion: '1' });
    await w.until(() => w.signals.some(s => s.kind === 'resync'));
    await new Promise(r => setTimeout(r, 100));
    expect(server.watcherCount).toBe(0);
    // A watch that is over is not kept to be stopped later.
    expect((c as unknown as { watches: Set<unknown> }).watches.size).toBe(0);
  });

  it('reconnects after the connection drops, and carries on from the last version it saw', async () => {
    const c = await start();
    const w = await collect(c);
    await w.until(() => server.watcherCount === 1);
    server.publishAdded('pods', pod('before'));
    await w.until(() => w.events().length === 1);

    server.dropWatchers();
    await w.until(() => server.watcherCount === 1);
    const reconnect = server.requests.filter(r => r.query.watch === 'true').at(-1)!;
    expect(Number(reconnect.query.resourceVersion)).toBeGreaterThan(100);

    server.publishAdded('pods', pod('after'));
    await w.until(() => w.events().length === 2);
    expect(w.events()[1].ref.name).toBe('after');
    w.handle.stop();
  });

  it('follows bookmarks so a quiet watch does not fall behind', async () => {
    const c = await start();
    const w = await collect(c);
    await w.until(() => server.watcherCount === 1);
    server.bookmark('pods');
    server.dropWatchers();
    await w.until(() => server.watcherCount === 1);
    const reconnect = server.requests.filter(r => r.query.watch === 'true').at(-1)!;
    expect(Number(reconnect.query.resourceVersion)).toBeGreaterThan(100);
    w.handle.stop();
  });

  it('stops for good when asked, and when the client closes', async () => {
    const c = await start();
    const w = await collect(c);
    await w.until(() => server.watcherCount === 1);
    w.handle.stop();
    await w.until(() => server.watcherCount === 0);
    const second = await collect(c);
    await second.until(() => server.watcherCount === 1);
    c.close();
    await second.until(() => server.watcherCount === 0);
  });

  it('follows only one named object and carries full object when name and withObject are passed', async () => {
    const c = await start();
    server.add('pods', pod('p1'));
    server.add('pods', pod('p2'));
    const events: KubeWatchEvent[] = [];
    const watch = await c.watch(
      key,
      { namespace: 'payments', name: 'p1', withObject: true },
      sig => {
        if (sig.kind === 'events') events.push(...sig.events);
      }
    );
    try {
      for (let i = 0; i < 50 && server.watcherCount === 0; i++) {
        await new Promise(r => setTimeout(r, 10));
      }
      server.update('pods', 'payments', 'p2', p => {
        p.status = { phase: 'Failed' };
      });
      server.update('pods', 'payments', 'p1', p => {
        p.status = { phase: 'Running' };
      });
      for (let i = 0; i < 50 && events.length === 0; i++) {
        await new Promise(r => setTimeout(r, 10));
      }
      expect(events.map(e => e.ref.name)).toEqual(['p1']);
      expect(events[0].object).toBeDefined();
      expect(events[0].object?.kind).toBe('Pod');
    } finally {
      watch.stop();
    }
  });

  it('filters watch events by labelSelector and delivers DELETED when an object stops matching', async () => {
    const c = await start();
    server.add('pods', {
      metadata: { name: 'p1', namespace: 'payments', labels: { app: 'web' } }
    });
    server.add('pods', {
      metadata: { name: 'p2', namespace: 'payments', labels: { app: 'worker' } }
    });

    const events: KubeWatchEvent[] = [];
    const watch = await c.watch(key, { namespace: 'payments', labelSelector: 'app=web' }, sig => {
      if (sig.kind === 'events') events.push(...sig.events);
    });

    try {
      for (let i = 0; i < 50 && server.watcherCount === 0; i++) {
        await new Promise(r => setTimeout(r, 10));
      }

      // Modifying non-matching p2 does not send event
      server.update('pods', 'payments', 'p2', p => {
        p.status = { phase: 'Running' };
      });

      // Modifying matching p1 to worker makes it stop matching -> arrives as DELETED
      server.update('pods', 'payments', 'p1', p => {
        p.metadata.labels.app = 'worker';
      });

      // Adding new matching pod
      server.publishAdded('pods', {
        metadata: { name: 'p3', namespace: 'payments', labels: { app: 'web' } }
      });

      for (let i = 0; i < 100 && events.length < 2; i++) {
        await new Promise(r => setTimeout(r, 20));
      }

      expect(events.map(e => [e.type, e.ref.name])).toEqual([
        ['DELETED', 'p1'],
        ['ADDED', 'p3']
      ]);
    } finally {
      watch.stop();
    }
  });

  it('filters watch events by fieldSelector and delivers DELETED when an object stops matching', async () => {
    const c = await start();
    server.add('pods', {
      metadata: { name: 'p1', namespace: 'payments' },
      spec: { nodeName: 'node-1' }
    });
    server.add('pods', {
      metadata: { name: 'p2', namespace: 'payments' },
      spec: { nodeName: 'node-2' }
    });

    const events: KubeWatchEvent[] = [];
    const watch = await c.watch(
      key,
      { namespace: 'payments', fieldSelector: 'spec.nodeName=node-1' },
      sig => {
        if (sig.kind === 'events') events.push(...sig.events);
      }
    );

    try {
      for (let i = 0; i < 50 && server.watcherCount === 0; i++) {
        await new Promise(r => setTimeout(r, 10));
      }

      // Modifying p1 nodeName to node-2 -> stops matching -> arrives as DELETED
      server.update('pods', 'payments', 'p1', p => {
        p.spec.nodeName = 'node-2';
      });

      // Adding new pod on node-1 -> arrives as ADDED
      server.publishAdded('pods', {
        metadata: { name: 'p3', namespace: 'payments' },
        spec: { nodeName: 'node-1' }
      });

      for (let i = 0; i < 100 && events.length < 2; i++) {
        await new Promise(r => setTimeout(r, 20));
      }

      expect(events.map(e => [e.type, e.ref.name])).toEqual([
        ['DELETED', 'p1'],
        ['ADDED', 'p3']
      ]);
    } finally {
      watch.stop();
    }
  });
});
