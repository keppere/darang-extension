import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { parse, stringify } from 'yaml';
import { KubeClient } from './KubeClient';
import type { StreamSignal } from './streams';
import type { KubeObjectRef, KubeWatchEvent } from '@ext/kubernetes/shared/types';

/**
 * The client against a real Kubernetes API server (k3s), for what the fake server can only imitate: the Table
 * format, the exec and port-forward WebSocket protocols, server-side dry runs, evictions.
 *
 *   docker run -d --name darang-k3s --label darang.lab=1 --privileged -p 127.0.0.1:16443:6443 \
 *     -v darang-k3s-data:/var/lib/rancher/k3s rancher/k3s:v1.30.4-k3s1 server --disable traefik --tls-san 127.0.0.1
 *   kubectl apply -f electron/kube/testing/cluster-fixtures.yaml
 *   (namespace `darang-uat`: a busybox pod `ticker` whose container is `main`, a 2-replica nginx Deployment `web`, a
 *   Service `web` on 8080 -> the port named `http`, and the Secret `creds` with `password: hunter2`)
 *   KUBE_TEST_KUBECONFIG=<kubeconfig with the server rewritten to 16443> npx vitest run <this file>
 *
 * Not run in CI (no cluster there).
 */
const kubeconfigPath = process.env.KUBE_TEST_KUBECONFIG;

const ns = 'darang-uat';
const ref = (resource: string, name: string, group = '', kind?: string): KubeObjectRef => ({
  group,
  version: 'v1',
  resource,
  kind,
  name,
  namespace: resource === 'nodes' ? undefined : ns
});
const pod = (name: string) => ref('pods', name, '', 'Pod');
const web = ref('deployments', 'web', 'apps', 'Deployment');

describe.skipIf(!kubeconfigPath)('a real cluster', () => {
  let client: KubeClient;
  beforeAll(() => {
    client = new KubeClient({ kubeconfig: readFileSync(kubeconfigPath!, 'utf8') });
  });
  afterAll(() => client?.close());

  const collect = () => {
    const signals: StreamSignal[] = [];
    return {
      signals,
      on: (s: StreamSignal) => signals.push(s),
      text: () =>
        signals
          .filter((s): s is Extract<StreamSignal, { kind: 'data' }> => s.kind === 'data')
          .map(s => s.data)
          .join('')
    };
  };
  const until = async (done: () => boolean, ms = 30_000) => {
    const end = Date.now() + ms;
    while (!done() && Date.now() < end) await new Promise(r => setTimeout(r, 200));
    expect(done()).toBe(true);
  };

  it('connects: version, who we are, and what we may do', async () => {
    const result = await client.connect();
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.serverVersion).toMatch(/^v1\.30\./);
    expect(result.steps.map(s => [s.id, s.state])).toEqual([
      ['config', 'ok'],
      ['plugin', 'skipped'],
      ['api', 'ok'],
      ['identity', expect.stringMatching(/ok|warn/)],
      ['permissions', expect.stringMatching(/ok|warn/)]
    ]);
  }, 60_000);

  it('discovers what the cluster serves and prints lists as kubectl does', async () => {
    const kinds = await client.discover();
    for (const resource of ['pods', 'deployments', 'services', 'nodes', 'secrets'])
      expect(
        kinds.some(k => k.resource === resource),
        resource
      ).toBe(true);
    const table = await client.list(
      { group: '', version: 'v1', resource: 'pods' },
      { namespace: ns }
    );
    expect(table.columns.map(c => c.name)).toEqual(
      expect.arrayContaining(['Name', 'Ready', 'Status', 'Restarts', 'Age'])
    );
    const names = table.refs.map(r => r.name);
    expect(names).toContain('ticker');
    expect(names.filter(n => n.startsWith('web-'))).toHaveLength(2);
    // The identity of each row travels beside its cells.
    expect(table.refs.every(r => r.namespace === ns && r.uid)).toBe(true);
    const status = table.columns.findIndex(c => c.name === 'Status');
    expect(table.rows[names.indexOf('ticker')][status]).toBe('Running');
  }, 60_000);

  it('shows an object, masks a Secret, and reveals one key on request', async () => {
    const yaml = await client.objectText(pod('ticker'), 'yaml');
    expect(parse(yaml).metadata.name).toBe('ticker');
    expect(yaml).not.toContain('managedFields');
    const secret = await client.objectText(ref('secrets', 'creds', '', 'Secret'), 'yaml');
    expect(secret).toContain('<redacted>');
    expect(secret).not.toContain('hunter2');
    expect(secret).not.toContain(Buffer.from('hunter2').toString('base64'));
    expect(await client.revealSecret(ref('secrets', 'creds', '', 'Secret'), 'password')).toBe(
      'hunter2'
    );
    const events = await client.events(pod('ticker'));
    expect(events.rows.length).toBeGreaterThan(0);
  }, 60_000);

  it("reads a pod's log, and follows it", async () => {
    const options = { container: 'main', follow: false, previous: false, timestamps: false };
    const done = collect();
    await client.logs({ namespace: ns, name: 'ticker' }, { ...options, tailLines: 3 }, done.on);
    await until(() => done.signals.some(s => s.kind === 'end'));
    expect(done.text()).toMatch(/tick \d+\n/);

    const live = collect();
    const handle = await client.logs(
      { namespace: ns, name: 'ticker' },
      { ...options, follow: true, tailLines: 1 },
      live.on
    );
    const before = live.text().length;
    await until(() => live.text().length > before + 12, 15_000);
    handle.stop();
  }, 90_000);

  it('runs a command in a pod on a terminal, and reports its exit code', async () => {
    const out = collect();
    const handle = await client.exec(
      { namespace: ns, name: 'ticker' },
      {
        container: 'main',
        command: ['sh', '-c', 'echo hello-from-pod; exit 3'],
        cols: 80,
        rows: 24
      },
      out.on
    );
    await until(() => out.signals.some(s => s.kind === 'end'), 30_000);
    expect(out.text()).toContain('hello-from-pod');
    const end = out.signals.find(s => s.kind === 'end') as Extract<StreamSignal, { kind: 'end' }>;
    // A non-zero exit is the command's answer: a code, not an error of the connection.
    expect(end.exitCode).toBe(3);
    expect(end.reason).toBeUndefined();
    handle.stop();

    const shell = collect();
    const session = await client.exec(
      { namespace: ns, name: 'ticker' },
      { container: 'main', command: ['sh'], cols: 100, rows: 30 },
      shell.on
    );
    session.write!('stty size; echo done-$((6*7))\n');
    await until(() => shell.text().includes('done-42'), 20_000);
    expect(shell.text()).toContain('30 100');
    session.resize!(120, 40);
    session.write!('stty size\n');
    await until(() => shell.text().includes('40 120'), 20_000);
    session.write!('exit\n');
    await until(() => shell.signals.some(s => s.kind === 'end'), 20_000);
  }, 120_000);

  it('forwards a port to a Service, by its named target port, through a ready pod', async () => {
    const tunnel = await client.tunnel({ namespace: ns, kind: 'service', name: 'web', port: 8080 });
    try {
      const body = await new Promise<string>((resolve, reject) => {
        const req = request({ socketPath: tunnel.socketPath, path: '/', method: 'GET' }, res => {
          let text = '';
          res.on('data', d => (text += d));
          res.on('end', () => resolve(`${res.statusCode} ${text}`));
        });
        req.on('error', reject);
        req.end();
      });
      expect(body).toMatch(/^200 [\s\S]*Welcome to nginx/);
      await expect(
        client.tunnel({ namespace: ns, kind: 'service', name: 'web', port: 9999 })
      ).rejects.toThrow(/no port 9999/);
    } finally {
      tunnel.close();
    }
  }, 60_000);

  it('follows changes with a watch', async () => {
    const events: KubeWatchEvent[] = [];
    const table = await client.list(
      { group: 'apps', version: 'v1', resource: 'deployments' },
      { namespace: ns }
    );
    const handle = await client.watch(
      { group: 'apps', version: 'v1', resource: 'deployments' },
      { namespace: ns, resourceVersion: table.resourceVersion },
      signal => signal.kind === 'events' && events.push(...signal.events)
    );
    await client.write({ type: 'scale', ref: web, replicas: 3 });
    await until(() => events.some(e => e.ref.name === 'web'), 20_000);
    handle.stop();
    await client.write({ type: 'scale', ref: web, replicas: 2 });
  }, 90_000);

  it('edits with a dry run first, patches only what changed, and refuses a clash', async () => {
    const original = await client.objectText(web, 'yaml');
    const doc = parse(original);
    doc.metadata.annotations = { ...(doc.metadata.annotations ?? {}), 'darang/uat': 'edited' };
    const edit = (yaml: string, was: string, dryRun: boolean) =>
      client.write({ type: 'apply', ref: web, yaml, original: was, dryRun });

    const dry = await edit(stringify(doc), original, true);
    expect(parse(dry.yaml!).metadata.annotations['darang/uat']).toBe('edited');
    expect(
      parse(await client.objectText(web, 'yaml')).metadata.annotations?.['darang/uat']
    ).toBeUndefined();

    await edit(stringify(doc), original, false);
    const afterText = await client.objectText(web, 'yaml');
    const after = parse(afterText);
    expect(after.metadata.annotations['darang/uat']).toBe('edited');

    // The same edit from the same starting point again: the field it writes is no longer what it started from.
    await expect(edit(stringify(doc), original, false)).rejects.toMatchObject({ status: 409 });

    // A field the cluster changed elsewhere meanwhile (a rollout counting replicas) is no clash.
    // A removed field really goes.
    delete after.metadata.annotations['darang/uat'];
    await edit(stringify(after), afterText, false);
    expect(
      parse(await client.objectText(web, 'yaml')).metadata.annotations?.['darang/uat']
    ).toBeUndefined();
  }, 90_000);

  it('restarts a Deployment and the cluster rolls it', async () => {
    await client.write({ type: 'restart', ref: web });
    const doc = parse(await client.objectText(web, 'yaml'));
    expect(
      doc.spec.template.metadata.annotations['kubectl.kubernetes.io/restartedAt']
    ).toBeTruthy();
  }, 60_000);

  it('indexes names, never a Secret', async () => {
    const entries = await client.indexNames();
    expect(entries.some(e => e.resource === 'deployments' && e.name === 'web')).toBe(true);
    expect(entries.some(e => e.resource === 'secrets')).toBe(false);
    expect(entries.some(e => e.resource === 'events')).toBe(false);
  }, 120_000);

  it('deletes a pod', async () => {
    // A pod of the Deployment: it is replaced, which is what makes this safe to run.
    const table = await client.list(
      { group: '', version: 'v1', resource: 'pods' },
      { namespace: ns }
    );
    const victim = table.refs.find(r => r.name.startsWith('web-'))!;
    const result = await client.write({ type: 'delete', ref: { ...victim, kind: 'Pod' } });
    expect(result.summary).toMatch(/^Deleted pod\//);
  }, 60_000);

  // A drain evicts the bare pod `ticker` for good (nothing recreates it) and unsettles the whole node, so it only
  // runs when asked: KUBE_TEST_DRAIN=1, then apply the seed again.
  it.skipIf(!process.env.KUBE_TEST_DRAIN)(
    'cordons and uncordons a node, and drains it',
    async () => {
      const nodes = await client.list({ group: '', version: 'v1', resource: 'nodes' });
      const node = { ...nodes.refs[0], kind: 'Node' };
      try {
        await client.write({ type: 'cordon', ref: node, unschedulable: true });
        expect(parse(await client.objectText(node, 'yaml')).spec.unschedulable).toBe(true);
        await client.write({ type: 'cordon', ref: node, unschedulable: false });
        expect(parse(await client.objectText(node, 'yaml')).spec.unschedulable).toBeFalsy();

        const drained = await client.write({ type: 'drain', ref: node });
        expect(drained.summary).toMatch(/^Cordoned .*: \d+ asked to leave/);
        expect(parse(await client.objectText(node, 'yaml')).spec.unschedulable).toBe(true);
        // Pods of the Deployment were asked to leave; the DaemonSet-free single node has no static pods here.
        expect(
          (drained.details ?? []).some(d => d.includes('asked to leave') && d.includes('web-'))
        ).toBe(true);
      } finally {
        await client.write({ type: 'cordon', ref: node, unschedulable: false });
      }
    },
    120_000
  );
});
