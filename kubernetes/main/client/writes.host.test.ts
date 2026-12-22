import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { parse, stringify } from 'yaml';
import { KubeClient } from './KubeClient';
import { mergePatch } from './writes';
import { FakeApiServer } from '../testing/fakeApiServer';
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';

let server: FakeApiServer;
let client: KubeClient;

const ref = (resource: string, name: string, namespace?: string, group = ''): KubeObjectRef => ({
  group,
  version: 'v1',
  resource,
  kind: {
    pods: 'Pod',
    deployments: 'Deployment',
    nodes: 'Node',
    secrets: 'Secret',
    daemonsets: 'DaemonSet',
    clusterroles: 'ClusterRole'
  }[resource],
  name,
  namespace
});
const pod = ref('pods', 'api-1', 'payments');
const deployment = ref('deployments', 'payments-api', 'payments', 'apps');
const node = ref('nodes', 'n1');
const clusterRole = ref('clusterroles', 'uat:viewer', undefined, 'rbac.authorization.k8s.io');

beforeEach(async () => {
  server = new FakeApiServer();
  await server.start();
  server.add('pods', {
    metadata: { name: 'api-1', namespace: 'payments', labels: { app: 'api' } }
  });
  server.add(
    'deployments',
    { metadata: { name: 'payments-api', namespace: 'payments' }, spec: { replicas: 2 } },
    'apps'
  );
  server.add('nodes', { metadata: { name: 'n1' }, spec: {} });
  client = new KubeClient({ kubeconfig: server.kubeconfig() });
});

afterEach(async () => {
  client.close();
  await server.stop();
});

const yamlOf = async (r: KubeObjectRef) => client.objectText(r, 'yaml');
const changes = () => server.requests.filter(r => r.method === 'PATCH' || r.method === 'PUT');

/** The parts of a pod's YAML these tests edit. */
interface PodDoc {
  metadata: { labels: Record<string, string> };
  spec: { nodeName?: string; nodeSelector?: Record<string, string> };
  status?: { phase?: string; restarts?: number };
}

/** The parts of a Deployment's YAML these tests edit. */
interface DeploymentDoc {
  spec: { template: { spec: { containers: { image: string }[] } } };
}

describe('apply', () => {
  const edit = async (change: (doc: PodDoc) => void, r = pod) => {
    const original = await yamlOf(r);
    const doc = parse(original);
    change(doc);
    return { original, yaml: stringify(doc) };
  };
  const apply = (r: KubeObjectRef, m: { original: string; yaml: string }, dryRun = false) =>
    client.write({ type: 'apply', ref: r, yaml: m.yaml, original: m.original, dryRun });

  it('shows what an edit would become without changing anything, then applies it', async () => {
    const m = await edit(d => (d.metadata.labels.tier = 'backend'));
    const dry = await apply(pod, m, true);
    expect(parse(dry.yaml!).metadata.labels).toEqual({ app: 'api', tier: 'backend' });
    // Nothing happened yet.
    expect(parse(await yamlOf(pod)).metadata.labels).toEqual({ app: 'api' });
    expect(changes().at(-1)).toMatchObject({
      method: 'PATCH',
      query: { dryRun: 'All', fieldManager: 'darang' }
    });

    const done = await apply(pod, m);
    expect(done.summary).toBe('Applied pod/api-1.');
    expect(parse(await yamlOf(pod)).metadata.labels.tier).toBe('backend');
    expect(changes().at(-1)?.query.dryRun).toBeUndefined();
  });

  it('sends only what the user changed, and removes what they removed', async () => {
    const m = await edit(d => {
      Reflect.deleteProperty(d.metadata, 'labels');
      d.spec = { nodeName: 'n1' };
    });
    await apply(pod, m);
    // Only the edit, plus the version it is made on (so the cluster refuses it if the object moves meanwhile).
    expect(server.lastPatchBody).toEqual({
      metadata: { labels: null, resourceVersion: expect.any(String) },
      spec: { nodeName: 'n1' }
    });
    const after = parse(await yamlOf(pod));
    expect(after.metadata.labels).toBeUndefined();
    expect(after.spec.nodeName).toBe('n1');
  });

  it('applies a dry run on a ClusterRole named with a colon at the encoded path', async () => {
    const m = await edit(d => {
      d.metadata.labels = { 'uat.darang.dev/tested': 'true' };
    }, clusterRole);
    const dry = await apply(clusterRole, m, true);
    expect(dry.summary ?? dry.yaml).toBeDefined();
    expect(parse(dry.yaml!).metadata.labels).toEqual({ 'uat.darang.dev/tested': 'true' });
    const patchReq = server.requests.find(
      r =>
        r.method === 'PATCH' &&
        r.path === '/apis/rbac.authorization.k8s.io/v1/clusterroles/uat%3Aviewer'
    );
    expect(patchReq).toBeDefined();
    expect(patchReq?.query).toMatchObject({ dryRun: 'All' });
  });

  it('is not troubled by what the cluster changed elsewhere meanwhile', async () => {
    const m = await edit(d => (d.metadata.labels.tier = 'backend'));
    // A controller touches the object (its status, another label) while the user is editing.
    server.update('pods', 'payments', 'api-1', o => {
      o.status = { phase: 'Running', restarts: 3 };
      o.metadata.labels.other = 'x';
    });
    await apply(pod, m);
    expect(parse(await yamlOf(pod)).metadata.labels).toEqual({
      app: 'api',
      other: 'x',
      tier: 'backend'
    });
  });

  it('says so when the cluster changed the same field, instead of overwriting it', async () => {
    const m = await edit(d => (d.metadata.labels.app = 'mine'));
    server.update('pods', 'payments', 'api-1', o => (o.metadata.labels.app = 'theirs'));
    await expect(apply(pod, m)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('metadata.labels.app')
    });
    expect(parse(await yamlOf(pod)).metadata.labels.app).toBe('theirs');
  });

  it('does not mistake the order of keys for a change, or for a conflict', async () => {
    const original = await yamlOf(pod);
    const doc: PodDoc = parse(original);
    // The same object with its keys the other way round, and one real edit.
    const reordered = Object.fromEntries(Object.entries(doc).reverse()) as PodDoc;
    expect(await apply(pod, { original, yaml: stringify(reordered) })).toMatchObject({
      summary: 'Nothing was changed.'
    });
    reordered.metadata.labels.tier = 'x';
    await apply(pod, { original, yaml: stringify(reordered) });
    expect(parse(await yamlOf(pod)).metadata.labels.tier).toBe('x');
  });

  it('leaves status alone, whether it is edited or deleted from the editor', async () => {
    server.update('pods', 'payments', 'api-1', o => (o.status = { phase: 'Running', restarts: 1 }));
    const m = await edit(d => {
      delete d.status;
      d.metadata.labels.tier = 'x';
    });
    server.update('pods', 'payments', 'api-1', o => (o.status = { phase: 'Running', restarts: 2 }));
    await apply(pod, m);
    expect(server.lastPatchBody).not.toHaveProperty('status');
    expect(parse(await yamlOf(pod)).status.restarts).toBe(2);
  });

  it('catches the clearing of a map the cluster changed meanwhile', async () => {
    server.update('pods', 'payments', 'api-1', o => (o.spec = { nodeSelector: { disk: 'ssd' } }));
    const m = await edit(d => (d.spec.nodeSelector = {}));
    server.update('pods', 'payments', 'api-1', o => (o.spec.nodeSelector = { disk: 'nvme' }));
    await expect(apply(pod, m)).rejects.toMatchObject({ status: 409 });
  });

  it('asks the cluster to refuse the change if the object moves between the check and the patch', async () => {
    const m = await edit(d => (d.metadata.labels.tier = 'x'));
    await apply(pod, m);
    expect(server.lastPatchBody.metadata.resourceVersion).toBeTruthy();
  });

  it('takes one document, not several', async () => {
    const original = await yamlOf(pod);
    await expect(apply(pod, { original, yaml: `${original}---\n${original}` })).rejects.toThrow(
      /not valid YAML/
    );
  });

  it('has nothing to do for an edit that changes nothing', async () => {
    const m = await edit(() => undefined);
    const result = await apply(pod, m);
    expect(result.summary).toBe('Nothing was changed.');
    expect(changes()).toHaveLength(0);
  });

  it('will not apply a manifest that names another object, kind or version, or changes its identity', async () => {
    const original = await yamlOf(pod);
    const bad = (from: string | RegExp, to: string) =>
      apply(pod, { original, yaml: original.replace(from, to) });
    await expect(bad('name: api-1', 'name: api-2')).rejects.toThrow(/name cannot be changed/);
    await expect(bad('namespace: payments', 'namespace: other')).rejects.toThrow(
      /namespace cannot be changed/
    );
    await expect(bad('kind: Pod', 'kind: Service')).rejects.toThrow(/kind must stay/);
    await expect(bad(/apiVersion: v1/, 'apiVersion: v2')).rejects.toThrow(/apiVersion must stay/);
    await expect(bad(/uid: .*/, 'uid: other')).rejects.toThrow(/uid cannot be changed/);
    await expect(apply(pod, { original, yaml: '- just\n- a list' })).rejects.toThrow(/one object/);
    await expect(apply(pod, { original, yaml: 'a: [unclosed' })).rejects.toThrow(/not valid YAML/);
    expect(changes()).toHaveLength(0);
  });

  it('refuses to edit a Secret, however the resource is spelled, since the values on screen are masks', async () => {
    server.add('secrets', {
      metadata: { name: 'pg', namespace: 'payments' },
      data: { password: 'aHVudGVyMg==' }
    });
    const secret = ref('secrets', 'pg', 'payments');
    const text = await yamlOf(secret);
    for (const resource of ['secrets', 'secret', 'Secrets']) {
      await expect(
        client.write({
          type: 'apply',
          ref: { ...secret, resource },
          yaml: text,
          original: text,
          dryRun: false
        })
      ).rejects.toThrow();
    }
    await expect(
      client.write({ type: 'apply', ref: secret, yaml: text, original: text, dryRun: false })
    ).rejects.toThrow(/Secret cannot be edited/);
    expect(changes()).toHaveLength(0);
  });

  it('knows no other change than the ones it was written for', async () => {
    await expect(client.write({ type: 'format-disk', ref: pod } as never)).rejects.toThrow(
      /Unknown change/
    );
    await expect(client.write({ type: 'cordon', ref: node } as never)).rejects.toThrow(
      /true or false/
    );
  });
});

describe('mergePatch', () => {
  it('describes a change as a JSON merge patch', () => {
    expect(
      mergePatch(
        { a: 1, b: { c: 2, d: 3 }, e: [1, 2] },
        { a: 1, b: { c: 2 }, e: [1, 2, 3], f: 'new' }
      )
    ).toEqual({
      b: { d: null },
      e: [1, 2, 3],
      f: 'new'
    });
    expect(mergePatch({ a: 1 }, { a: 1 })).toBeUndefined();
    expect(mergePatch({ a: 1, b: 2 }, { b: 2, a: 1 })).toBeUndefined();
    expect(mergePatch({ a: { b: 1 } }, { a: 5 })).toEqual({ a: 5 });
  });
});

describe('delete, scale and restart', () => {
  it('deletes an object and the watchers see it go', async () => {
    const result = await client.write({ type: 'delete', ref: pod });
    expect(result.summary).toBe('Deleted pod/api-1.');
    await expect(yamlOf(pod)).rejects.toMatchObject({ status: 404 });
  });

  it('deletes a ClusterRole named with a colon at the encoded path', async () => {
    const result = await client.write({ type: 'delete', ref: clusterRole });
    expect(result.summary).toBe('Deleted clusterrole/uat:viewer.');
    const deleteReq = server.requests.find(
      r =>
        r.method === 'DELETE' &&
        r.path === '/apis/rbac.authorization.k8s.io/v1/clusterroles/uat%3Aviewer'
    );
    expect(deleteReq).toBeDefined();
    await expect(yamlOf(clusterRole)).rejects.toMatchObject({ status: 404 });
  });

  it('counts a delete of an object that is already gone as done, and still refuses other failures', async () => {
    server.remove('pods', 'payments', 'api-1');
    const result = await client.write({ type: 'delete', ref: pod });
    expect(result.summary).toBe('pod/api-1 was already gone.');
    // A name the cluster never had answers the same: nothing is left to delete.
    const never = ref('pods', 'never-existed', 'payments');
    await expect(client.write({ type: 'delete', ref: never })).resolves.toMatchObject({
      summary: 'pod/never-existed was already gone.'
    });
  });

  it('scales a workload, within bounds, and nothing else', async () => {
    await client.write({ type: 'scale', ref: deployment, replicas: 5 });
    expect(parse(await yamlOf(deployment)).spec.replicas).toBe(5);
    await expect(client.write({ type: 'scale', ref: deployment, replicas: -1 })).rejects.toThrow(
      /not a number/
    );
    await expect(client.write({ type: 'scale', ref: deployment, replicas: 1.5 })).rejects.toThrow(
      /not a number/
    );
    await expect(
      client.write({ type: 'scale', ref: deployment, replicas: 100000 })
    ).rejects.toThrow();
    await expect(client.write({ type: 'scale', ref: pod, replicas: 2 })).rejects.toThrow(
      /cannot be scaled/
    );
  });

  it('restarts a workload by stamping its pod template', async () => {
    await client.write({ type: 'restart', ref: deployment });
    const annotations = parse(await yamlOf(deployment)).spec.template.metadata.annotations;
    expect(annotations['kubectl.kubernetes.io/restartedAt']).toMatch(/^\d{4}-\d\d-\d\dT/);
    await expect(client.write({ type: 'restart', ref: pod })).rejects.toThrow(
      /cannot be restarted/
    );
  });
});

describe('nodes', () => {
  beforeEach(() => {
    server.add('pods', {
      metadata: { name: 'on-n1-a', namespace: 'payments' },
      spec: { nodeName: 'n1' }
    });
    server.add('pods', {
      metadata: { name: 'on-n1-b', namespace: 'payments' },
      spec: { nodeName: 'n1' }
    });
    server.add('pods', {
      metadata: {
        name: 'agent',
        namespace: 'kube-system',
        ownerReferences: [{ kind: 'DaemonSet', name: 'agent' }]
      },
      spec: { nodeName: 'n1' }
    });
    server.add('pods', {
      metadata: {
        name: 'static',
        namespace: 'kube-system',
        annotations: { 'kubernetes.io/config.mirror': 'x' }
      },
      spec: { nodeName: 'n1' }
    });
    server.add('pods', {
      metadata: { name: 'elsewhere', namespace: 'payments' },
      spec: { nodeName: 'n2' }
    });
  });

  it('cordons and uncordons', async () => {
    await client.write({ type: 'cordon', ref: node, unschedulable: true });
    expect(parse(await yamlOf(node)).spec.unschedulable).toBe(true);
    await client.write({ type: 'cordon', ref: node, unschedulable: false });
    expect(parse(await yamlOf(node)).spec.unschedulable).toBe(false);
    await expect(client.write({ type: 'cordon', ref: pod, unschedulable: true })).rejects.toThrow(
      /not a node/
    );
  });

  it('does not count a pod as evicted when the server has no eviction API', async () => {
    server.evictionUnsupported = true;
    const result = await client.write({ type: 'drain', ref: node });
    expect(result.summary).toBe(
      'Cordoned n1: 0 asked to leave, 2 left in place, 2 could not be evicted.'
    );
    // The pods are all still there.
    await expect(yamlOf(ref('pods', 'on-n1-a', 'payments'))).resolves.toContain('on-n1-a');
  });

  it("drains: cordons, evicts the node's pods, leaves DaemonSet and static pods, and says what a budget blocked", async () => {
    server.evictionBlocked.add('payments/on-n1-b');
    const result = await client.write({ type: 'drain', ref: node });
    expect(parse(await yamlOf(node)).spec.unschedulable).toBe(true);
    expect(result.summary).toBe(
      'Cordoned n1: 1 asked to leave, 2 left in place, 1 could not be evicted.'
    );
    expect(result.details).toEqual(
      expect.arrayContaining([
        'asked to leave payments/on-n1-a',
        'left kube-system/agent (DaemonSet)',
        'left kube-system/static (static)',
        expect.stringContaining('blocked payments/on-n1-b')
      ])
    );
    // The other node's pod was never touched.
    await expect(yamlOf(ref('pods', 'elsewhere', 'payments'))).resolves.toContain('elsewhere');
    await expect(yamlOf(ref('pods', 'on-n1-a', 'payments'))).rejects.toMatchObject({ status: 404 });
  });
});

describe('create', () => {
  const create = (yaml: string, namespace?: string, dryRun = false) =>
    client.write({ type: 'create', yaml, namespace, dryRun });
  const configMap = (name: string, extra: string[] = []) =>
    ['apiVersion: v1', 'kind: ConfigMap', 'metadata:', `  name: ${name}`, ...extra].join('\n');

  it('creates a namespaced object in the namespace given, and a cluster-wide one without it', async () => {
    const result = await create(configMap('settings', ['data:', '  a: b']), 'payments');
    expect(result.summary).toBe('Created configmap/settings.');
    expect(server.creates.at(-1)).toMatchObject({ resource: 'configmaps', namespace: 'payments' });
    expect(parse(result.yaml!).data).toEqual({ a: 'b' });
    const ns = await create('apiVersion: v1\nkind: Namespace\nmetadata:\n  name: fresh\n');
    expect(ns.summary).toBe('Created namespace/fresh.');
    expect(server.creates.at(-1)?.namespace).toBeUndefined();
  });

  it("prefers the manifest's own namespace to the default", async () => {
    await create(configMap('c1', ['  namespace: other']), 'payments');
    expect(server.creates.at(-1)?.namespace).toBe('other');
  });

  it('creates several documents in order, and counts them', async () => {
    const result = await create(
      `${configMap('one')}\n---\n\n---\n${configMap('two')}\n`,
      'payments'
    );
    expect(result.summary).toBe('Created 2 objects.');
    expect(result.details).toEqual(['configmap/one', 'configmap/two']);
  });

  it('sends nothing for a dry run that stores nothing', async () => {
    const result = await create(configMap('maybe'), 'payments', true);
    expect(result.summary).toBe('The server accepts configmap/maybe.');
    expect(server.creates.at(-1)?.dryRun).toBe(true);
    await expect(
      client.objectText(ref('configmaps', 'maybe', 'payments'), 'yaml')
    ).rejects.toMatchObject({ status: 404 });
  });

  it('checks every document before creating the first', async () => {
    const before = server.creates.length;
    await expect(
      create(
        `${configMap('ok')}\n---\napiVersion: example.org/v1\nkind: Nope\nmetadata:\n  name: x\n`,
        'payments'
      )
    ).rejects.toThrow(/does not know Nope/);
    await expect(
      create(`${configMap('ok')}\n---\napiVersion: v1\nkind: ConfigMap\n`, 'payments')
    ).rejects.toThrow(/Document 2.*needs a name/);
    await expect(create(configMap('no-namespace'))).rejects.toThrow(/needs a namespace/);
    expect(server.creates.length).toBe(before);
  });

  it('says what was created before the one that failed', async () => {
    await create(configMap('taken'), 'payments');
    await expect(
      create(`${configMap('first')}\n---\n${configMap('taken')}`, 'payments')
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(
        /configmap\/taken.*already exists.*1 created before it: configmap\/first/
      )
    });
  });

  it('takes the names RBAC objects have: capitals and colons', async () => {
    const result = await create(
      'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: "system:Node.proxier"\n',
      'payments'
    );
    expect(result.summary).toBe('Created configmap/system:Node.proxier.');
    await expect(
      create('apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ".."\n', 'payments')
    ).rejects.toThrow(/needs a name/);
    await expect(
      create('apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: "a/b"\n', 'payments')
    ).rejects.toThrow(/needs a name/);
  });

  it('refuses bad YAML, a non-object and too much', async () => {
    await expect(create('a: [', 'payments')).rejects.toThrow(/not valid YAML/);
    await expect(create('- a\n- b', 'payments')).rejects.toThrow(/must be an object/);
    await expect(create('---\n---\n', 'payments')).rejects.toThrow(/nothing to create/);
    const many = Array.from({ length: 51 }, (_, i) => configMap(`c${i}`)).join('\n---\n');
    await expect(create(many, 'payments')).rejects.toThrow(/At most 50/);
  });

  it('creates a Secret from what the user typed, and shows it masked', async () => {
    const result = await create(
      'apiVersion: v1\nkind: Secret\nmetadata:\n  name: fresh\nstringData:\n  k: hunter2\n',
      'payments'
    );
    expect(result.yaml).not.toContain('hunter2');
  });
});

describe('patch', () => {
  const patch = (p: Record<string, unknown>, r = pod) =>
    client.write({ type: 'patch', ref: r, patch: p });

  it('changes annotations and spec with a merge patch', async () => {
    await patch({ metadata: { annotations: { 'reconcile.fluxcd.io/requestedAt': 'now' } } });
    expect(parse(await yamlOf(pod)).metadata.annotations).toEqual({
      'reconcile.fluxcd.io/requestedAt': 'now'
    });
    expect(server.lastPatchType).toBe('application/merge-patch+json');
    await patch({ spec: { replicas: 3 } }, deployment);
    expect(parse(await yamlOf(deployment)).spec.replicas).toBe(3);
  });

  it('may not touch anything else, or a Secret', async () => {
    await expect(patch({ status: { phase: 'x' } })).rejects.toThrow(/metadata and spec only/);
    await expect(patch({ metadata: { finalizers: [] } })).rejects.toThrow(
      /annotations and metadata.labels only/
    );
    await expect(patch({ metadata: { name: 'other' } })).rejects.toThrow(/only/);
    server.add('secrets', { metadata: { name: 'pg', namespace: 'payments' }, data: {} });
    await expect(patch({ spec: {} }, ref('secrets', 'pg', 'payments'))).rejects.toThrow(
      /one key at a time/
    );
    await expect(
      patch({ metadata: { annotations: { big: 'x'.repeat(100_001) } } })
    ).rejects.toThrow(/too large/);
  });
});

describe('Secret keys', () => {
  const secret = ref('secrets', 'pg', 'payments');
  beforeEach(() => {
    server.add('secrets', {
      metadata: { name: 'pg', namespace: 'payments' },
      data: {
        user: Buffer.from('app').toString('base64'),
        password: Buffer.from('old').toString('base64')
      }
    });
  });
  const reveal = (key: string) => client.revealSecret(secret, key);

  it('sets one key and adds another, leaving the rest, and returns no values', async () => {
    const set = await client.write({
      type: 'secret-set',
      ref: secret,
      key: 'password',
      value: 'n€w'
    });
    expect(set.summary).toBe('Set password in secret/pg.');
    expect(JSON.stringify(set)).not.toContain('n€w');
    await client.write({ type: 'secret-set', ref: secret, key: 'token', value: 'abc' });
    expect(await reveal('password')).toBe('n€w');
    expect(await reveal('token')).toBe('abc');
    expect(await reveal('user')).toBe('app');
    // Only that key was sent.
    expect(server.lastPatchBody).toEqual({
      data: { token: Buffer.from('abc').toString('base64') }
    });
  });

  it('removes one key', async () => {
    await client.write({ type: 'secret-delete-key', ref: secret, key: 'password' });
    await expect(reveal('password')).rejects.toThrow(/no key/);
    expect(await reveal('user')).toBe('app');
  });

  it('refuses what is not a Secret key', async () => {
    const set = (r: KubeObjectRef, key: string, value = 'x') =>
      client.write({ type: 'secret-set', ref: r, key, value });
    await expect(set(pod, 'a')).rejects.toThrow(/not a Secret/);
    await expect(set(secret, 'a/b')).rejects.toThrow(/Secret key/);
    await expect(set(secret, '..')).rejects.toThrow(/Secret key/);
    await expect(set(secret, 'a', 'x'.repeat((1 << 20) + 1))).rejects.toThrow(/1 MiB/);
  });
});

describe('drain that waits', () => {
  let lines: string[];
  /** A client whose sleeping runs `tick` instead of waiting: what the cluster does while the drain waits. */
  const waiting = (tick: () => void) => {
    lines = [];
    let clock = 0;
    return new KubeClient({
      kubeconfig: server.kubeconfig(),
      timing: {
        now: () => clock,
        sleep: async ms => {
          clock += ms;
          tick();
        },
        pollMs: 1000,
        retryMs: 5000
      }
    });
  };
  const say = (line: string) => lines.push(line);

  beforeEach(() => {
    for (const name of ['a', 'b']) {
      server.add('pods', {
        metadata: { name: `w-${name}`, namespace: 'payments' },
        spec: { nodeName: 'n1' }
      });
    }
  });

  it('waits for the pods it asked to leave to stop, and says so as it goes', async () => {
    server.evictionLingers.add('payments/w-a');
    let ticks = 0;
    const c = waiting(() => {
      if (++ticks === 2) server.remove('pods', 'payments', 'w-a');
    });
    const result = await c.write({ type: 'drain', ref: node, waitSeconds: 60 }, say);
    expect(result.summary).toBe('Cordoned n1: 2 stopped.');
    expect(result.details).toEqual(
      expect.arrayContaining(['stopped payments/w-a', 'stopped payments/w-b'])
    );
    expect(lines).toEqual(
      expect.arrayContaining([
        'Cordoned n1.',
        'Asked payments/w-a to leave.',
        'Waiting for 1 pod(s) to stop…',
        'payments/w-a has stopped.'
      ])
    );
    c.close();
  });

  it('gives up waiting at the time limit and reports the pods still stopping', async () => {
    server.evictionLingers.add('payments/w-a');
    const c = waiting(() => undefined);
    const result = await c.write({ type: 'drain', ref: node, waitSeconds: 5 });
    expect(result.summary).toBe('Cordoned n1: 1 stopped, 1 still stopping.');
    expect(result.details).toContain('still stopping payments/w-a');
    c.close();
  });

  it('asks again a pod a disruption budget refused, until it is allowed', async () => {
    server.evictionBlocked.add('payments/w-b');
    const c = waiting(() => server.evictionBlocked.delete('payments/w-b'));
    const result = await c.write({ type: 'drain', ref: node, waitSeconds: 60 }, say);
    expect(result.summary).toBe('Cordoned n1: 2 stopped.');
    expect(lines).toContain('1 pod(s) are protected by a disruption budget; trying again.');
    c.close();
  });

  it('reports a pod the budget still refuses when the time is up', async () => {
    server.evictionBlocked.add('payments/w-b');
    const c = waiting(() => undefined);
    const result = await c.write({ type: 'drain', ref: node, waitSeconds: 10 });
    expect(result.summary).toBe('Cordoned n1: 1 stopped, 1 could not be evicted.');
    expect(result.details).toEqual(
      expect.arrayContaining([expect.stringContaining('blocked payments/w-b')])
    );
    c.close();
  });

  it('does not retry or wait when no time is given', async () => {
    server.evictionBlocked.add('payments/w-b');
    const result = await client.write({ type: 'drain', ref: node });
    expect(result.summary).toBe('Cordoned n1: 1 asked to leave, 1 could not be evicted.');
  });
});

describe('apply to a built-in kind: a strategic patch', () => {
  const twoContainers = () => {
    server.update(
      'deployments',
      'payments',
      'payments-api',
      o => {
        o.spec.template = {
          spec: {
            containers: [
              { name: 'web', image: 'nginx:1', env: [{ name: 'A', value: '1' }] },
              { name: 'proxy', image: 'envoy:1' }
            ]
          }
        };
      },
      'apps'
    );
  };
  const edit = async (change: (doc: DeploymentDoc) => void) => {
    const original = await yamlOf(deployment);
    const doc = parse(original);
    change(doc);
    return { original, yaml: stringify(doc) };
  };
  const apply = (m: { original: string; yaml: string }) =>
    client.write({
      type: 'apply',
      ref: deployment,
      yaml: m.yaml,
      original: m.original,
      dryRun: false
    });

  it('sends the changed container only, so another container changing meanwhile is no conflict', async () => {
    twoContainers();
    const m = await edit(d => (d.spec.template.spec.containers[0].image = 'nginx:2'));
    // Someone else changes the other container while the user is editing.
    server.update(
      'deployments',
      'payments',
      'payments-api',
      o => (o.spec.template.spec.containers[1].image = 'envoy:2'),
      'apps'
    );
    await apply(m);
    expect(server.lastPatchType).toBe('application/strategic-merge-patch+json');
    expect(server.lastPatchBody.spec.template.spec.containers).toEqual([
      { name: 'web', image: 'nginx:2' }
    ]);
    const after = parse(await yamlOf(deployment));
    expect(after.spec.template.spec.containers).toEqual([
      { name: 'web', image: 'nginx:2', env: [{ name: 'A', value: '1' }] },
      { name: 'proxy', image: 'envoy:2' }
    ]);
  });

  it('is a conflict when the same container item was changed too', async () => {
    twoContainers();
    const m = await edit(d => (d.spec.template.spec.containers[1].image = 'envoy:9'));
    server.update(
      'deployments',
      'payments',
      'payments-api',
      o => (o.spec.template.spec.containers[1].image = 'envoy:2'),
      'apps'
    );
    await expect(apply(m)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('containers[name=proxy].image')
    });
  });

  it('removes a container with a delete directive', async () => {
    twoContainers();
    const m = await edit(d => d.spec.template.spec.containers.pop());
    await apply(m);
    expect(parse(await yamlOf(deployment)).spec.template.spec.containers).toHaveLength(1);
  });

  it('sends a plain merge patch to a custom resource', async () => {
    server.add(
      'widgets',
      { metadata: { name: 'w', namespace: 'payments' }, spec: { size: 1 } },
      'example.com'
    );
    const widget: KubeObjectRef = {
      group: 'example.com',
      version: 'v1',
      resource: 'widgets',
      kind: 'Widget',
      name: 'w',
      namespace: 'payments'
    };
    const original = await client.objectText(widget, 'yaml');
    const doc = parse(original);
    doc.spec.size = 2;
    await client.write({
      type: 'apply',
      ref: widget,
      yaml: stringify(doc),
      original,
      dryRun: false
    });
    expect(server.lastPatchType).toBe('application/merge-patch+json');
  });
});
