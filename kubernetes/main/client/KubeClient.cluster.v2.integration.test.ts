import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { parse, stringify } from 'yaml';
import { KubeClient } from './KubeClient';
import { encodeRelease } from './helm';
import type { StreamSignal } from './streams';
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';

/**
 * The V2 features against a real Kubernetes API server (k3s), for what the fake server only imitates: strategic
 * merge patches, server-side apply, metrics-server, evictions, the RBAC reviews and a real port-forward. Same lab
 * and seed as `KubeClient.cluster.integration.test.ts` (namespace `darang-uat`: a `ticker` pod, a 2-replica `web`
 * Deployment with containers `web` and `sidecar`, a Service `web` 8080 -> http, a Secret `creds`).
 *
 *   KUBE_TEST_KUBECONFIG=<kubeconfig> npx vitest run electron/kube/client/KubeClient.cluster.v2.integration.test.ts
 *   KUBE_TEST_DRAIN=1 also drains the node (it evicts the bare `ticker` pod for good).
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
  namespace: ns
});
const web = ref('deployments', 'web', 'apps', 'Deployment');
const until = async (done: () => boolean | Promise<boolean>, ms = 60_000) => {
  const end = Date.now() + ms;
  while (!(await done()) && Date.now() < end) await new Promise(r => setTimeout(r, 500));
  expect(await done()).toBe(true);
};

function get(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: '/', method: 'GET' }, res => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => resolve(body));
    })
      .on('error', reject)
      .end();
  });
}

describe.skipIf(!kubeconfigPath)('V2 against a real cluster', () => {
  let client: KubeClient;

  /** Wait for a rollout to finish: exactly the two `web` pods, both running, none going away. */
  const settled = async () =>
    until(async () => {
      const table = await client.list(
        { group: '', version: 'v1', resource: 'pods' },
        { namespace: ns }
      );
      const status = table.columns.findIndex(c => c.name === 'Status');
      const ready = table.columns.findIndex(c => c.name === 'Ready');
      const mine = table.rows.filter((_, i) => table.refs[i].name.startsWith('web-'));
      return mine.length === 2 && mine.every(r => r[status] === 'Running' && r[ready] === '2/2');
    }, 120_000);

  beforeAll(() => {
    client = new KubeClient({ kubeconfig: readFileSync(kubeconfigPath!, 'utf8') });
  });
  afterAll(() => client?.close());

  it('reads CPU and memory from metrics-server', async () => {
    let answer = await client.metrics('pods', ns);
    // metrics-server needs a minute after the cluster starts.
    await until(async () => {
      answer = await client.metrics('pods', ns);
      return answer.available && answer.rows.length >= 3;
    }, 120_000);
    expect(answer.rows.map(r => r.name).sort()).toEqual(
      expect.arrayContaining(['ticker', expect.stringMatching(/^web-/)])
    );
    expect(answer.rows[0].containers?.length).toBeGreaterThan(0);
    const nodes = await client.metrics('nodes');
    expect(nodes.available).toBe(true);
    expect(nodes.rows[0].allocatable?.cpuMilli).toBeGreaterThan(0);
    expect(nodes.rows[0].cpuMilli).toBeGreaterThan(0);
  }, 150_000);

  it('creates objects from YAML after a server dry run, and removes them', async () => {
    const yaml = ['one', 'two']
      .map(n => `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: v2-${n}\ndata:\n  k: ${n}\n`)
      .join('---\n');
    const dry = await client.write({ type: 'create', yaml, namespace: ns, dryRun: true });
    expect(dry.summary).toBe('The server accepts 2 objects.');
    await expect(client.objectText(ref('configmaps', 'v2-one'), 'yaml')).rejects.toMatchObject({
      status: 404
    });
    const made = await client.write({ type: 'create', yaml, namespace: ns, dryRun: false });
    expect(made.summary).toBe('Created 2 objects.');
    await expect(
      client.write({ type: 'create', yaml, namespace: ns, dryRun: false })
    ).rejects.toMatchObject({ status: 409 });
    for (const n of ['one', 'two']) {
      await client.write({ type: 'delete', ref: ref('configmaps', `v2-${n}`, '', 'ConfigMap') });
    }
  }, 60_000);

  it('patches one container of a Deployment without touching the other, though both were edited', async () => {
    const containersOf = async () =>
      (
        parse(await client.objectText(web, 'yaml')) as {
          spec: { template: { spec: { containers: Array<{ name: string; env?: unknown[] }> } } };
        }
      ).spec.template.spec.containers;

    // The user starts editing the `web` container...
    const stale = await client.objectText(web, 'yaml');
    const edit = parse(stale);
    edit.spec.template.spec.containers.find((c: { name: string }) => c.name === 'web').env = [
      { name: 'EDITED_BY', value: 'user' }
    ];

    // ...while someone else edits `sidecar`. A merge patch would send the whole list and clash with them.
    const theirs = await client.objectText(web, 'yaml');
    const other = parse(theirs);
    other.spec.template.spec.containers.find((c: { name: string }) => c.name === 'sidecar').env = [
      { name: 'EDITED_BY', value: 'colleague' }
    ];
    await client.write({
      type: 'apply',
      ref: web,
      yaml: stringify(other),
      original: theirs,
      dryRun: false
    });

    const done = await client.write({
      type: 'apply',
      ref: web,
      yaml: stringify(edit),
      original: stale,
      dryRun: false
    });
    expect(done.summary).toBe('Applied deployment/web.');
    const after = await containersOf();
    expect(after.find(c => c.name === 'web')?.env).toEqual([{ name: 'EDITED_BY', value: 'user' }]);
    expect(after.find(c => c.name === 'sidecar')?.env).toEqual([
      { name: 'EDITED_BY', value: 'colleague' }
    ]);
    expect(after).toHaveLength(2);

    // The same container edited by both is a conflict, not an overwrite.
    const again = await client.objectText(web, 'yaml');
    const mine = parse(again);
    mine.spec.template.spec.containers.find((c: { name: string }) => c.name === 'sidecar').env = [
      { name: 'EDITED_BY', value: 'me' }
    ];
    const theirs2 = parse(again);
    theirs2.spec.template.spec.containers.find((c: { name: string }) => c.name === 'sidecar').env =
      [{ name: 'EDITED_BY', value: 'them again' }];
    await client.write({
      type: 'apply',
      ref: web,
      yaml: stringify(theirs2),
      original: again,
      dryRun: false
    });
    await expect(
      client.write({
        type: 'apply',
        ref: web,
        yaml: stringify(mine),
        original: again,
        dryRun: false
      })
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('containers[name=sidecar]')
    });

    // Put it back.
    const clean = await client.objectText(web, 'yaml');
    const reset = parse(clean);
    for (const c of reset.spec.template.spec.containers) delete c.env;
    await client.write({
      type: 'apply',
      ref: web,
      yaml: stringify(reset),
      original: clean,
      dryRun: false
    });
    expect((await containersOf()).every(c => c.env === undefined)).toBe(true);
    await settled();
  }, 240_000);

  it('sets and removes one key of a Secret, leaving the others', async () => {
    const creds = ref('secrets', 'creds', '', 'Secret');
    await client.write({ type: 'secret-set', ref: creds, key: 'token', value: 'abc\ndef' });
    expect(await client.revealSecret(creds, 'token')).toBe('abc\ndef');
    expect(await client.revealSecret(creds, 'password')).toBe('hunter2');
    await client.write({ type: 'secret-delete-key', ref: creds, key: 'token' });
    await expect(client.revealSecret(creds, 'token')).rejects.toThrow(/no key/);
    expect(await client.revealSecret(creds, 'user')).toBe('app');
  }, 60_000);

  it('reviews what this account may do, and who else can', async () => {
    const rules = await client.rbacRules(ns);
    expect(rules.rules.length).toBeGreaterThan(0);
    expect(
      await client.rbacCan({ verb: 'get', group: '', resource: 'pods', namespace: ns })
    ).toEqual(expect.objectContaining({ allowed: true }));
    const who = await client.rbacWhoCan({
      verb: 'get',
      group: '',
      resource: 'pods',
      namespace: ns
    });
    expect(who.warnings).toEqual([]);
    // cluster-admin is bound to system:masters, and that group is always listed.
    expect(who.subjects.map(s => s.name)).toContain('system:masters');
    expect(who.subjects.find(s => s.name === 'system:masters')?.via.length).toBeGreaterThan(0);
  }, 60_000);

  it('reads the logs of every pod of a Deployment as one, marked by pod', async () => {
    await settled();
    const lines: string[] = [];
    let ended = false;
    const handle = await client.mergedLogs(
      {
        namespace: ns,
        labelSelector: 'app=web',
        container: 'sidecar',
        options: { follow: false, previous: false, timestamps: false, tailLines: 5 }
      },
      (s: StreamSignal) => {
        if (s.kind === 'data') lines.push(...s.data.split('\n').filter(Boolean));
        else ended = true;
      }
    );
    await until(() => ended);
    handle.stop();
    const pods = new Set(lines.map(l => l.split(/\s+/)[0]));
    expect(pods.size).toBe(2);
    expect([...pods].every(p => p.startsWith('web-'))).toBe(true);
    expect(lines.every(l => l.includes('sidecar alive'))).toBe(true);
  }, 60_000);

  it('forwards several ports to this computer, to a Service by its named target port', async () => {
    await settled();
    const pods = (
      await client.list({ group: '', version: 'v1', resource: 'pods' }, { namespace: ns })
    ).refs.filter(r => r.name.startsWith('web-'));
    const forward = await client.localForward({ namespace: ns, kind: 'service', name: 'web' }, [
      { local: 0, remote: 8080 }
    ]);
    try {
      expect(await get(forward.pairs[0].local)).toContain('Welcome to nginx');
    } finally {
      forward.close();
    }
    const two = await client.localForward({ namespace: ns, kind: 'pod', name: pods[0].name }, [
      { local: 0, remote: 80 },
      { local: 0, remote: 'http' }
    ]);
    try {
      expect(two.pairs[0].local).not.toBe(two.pairs[1].local);
      for (const pair of two.pairs) expect(await get(pair.local)).toContain('Welcome to nginx');
    } finally {
      two.close();
    }
    await expect(get(two.pairs[0].local)).rejects.toThrow();
  }, 60_000);

  it('rolls a Helm release back by applying the older manifest, and leaves a record helm can read', async () => {
    const manifestOf = (name: string) =>
      `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ${name}\n  namespace: ${ns}\ndata:\n  from: ${name}\n`;
    const release = (version: number, status: string, manifest: string) => ({
      name: 'v2-demo',
      namespace: ns,
      version,
      info: {
        status,
        last_deployed: new Date().toISOString(),
        first_deployed: new Date().toISOString()
      },
      chart: { metadata: { name: 'demo', version: `1.${version}.0` }, values: {} },
      config: {},
      manifest,
      hooks: []
    });
    for (const [version, status, name] of [
      [1, 'superseded', 'v2-demo-one'],
      [2, 'deployed', 'v2-demo-two']
    ] as const) {
      await client.write({
        type: 'create',
        yaml: stringify({
          apiVersion: 'v1',
          kind: 'Secret',
          type: 'helm.sh/release.v1',
          metadata: {
            name: `sh.helm.release.v1.v2-demo.v${version}`,
            labels: { name: 'v2-demo', owner: 'helm', status, version: String(version) }
          },
          data: { release: encodeRelease(release(version, status, manifestOf(name)) as never) }
        }),
        namespace: ns,
        dryRun: false
      });
    }
    await client.write({
      type: 'create',
      yaml: manifestOf('v2-demo-two'),
      namespace: ns,
      dryRun: false
    });

    try {
      const preview = await client.write({
        type: 'helm-rollback',
        namespace: ns,
        release: 'v2-demo',
        revision: 1,
        dryRun: true
      });
      expect(preview.details).toEqual([
        'apply ConfigMap/darang-uat/v2-demo-one',
        'delete ConfigMap/darang-uat/v2-demo-two'
      ]);
      const done = await client.write({
        type: 'helm-rollback',
        namespace: ns,
        release: 'v2-demo',
        revision: 1,
        dryRun: false
      });
      expect(done.summary).toContain('now revision 3');
      expect(await client.objectText(ref('configmaps', 'v2-demo-one'), 'yaml')).toContain(
        'from: v2-demo-one'
      );
      await expect(
        client.objectText(ref('configmaps', 'v2-demo-two'), 'yaml')
      ).rejects.toMatchObject({
        status: 404
      });
      const detail = await client.helmRelease(ns, 'v2-demo');
      expect(detail).toMatchObject({
        revision: 3,
        status: 'deployed',
        description: 'Rollback to 1'
      });
      expect(detail.history.map(h => [h.revision, h.status])).toEqual([
        [3, 'deployed'],
        [2, 'superseded'],
        [1, 'superseded']
      ]);
      const list = await client.helmReleases(ns);
      expect(list.map(r => r.name)).toContain('v2-demo');
    } finally {
      // Leave the namespace as it was found.
      for (const name of ['v2-demo-one', 'v2-demo-two']) {
        await client
          .write({ type: 'delete', ref: ref('configmaps', name, '', 'ConfigMap') })
          .catch(() => undefined);
      }
      for (const v of [1, 2, 3]) {
        await client
          .write({
            type: 'delete',
            ref: ref('secrets', `sh.helm.release.v1.v2-demo.v${v}`, '', 'Secret')
          })
          .catch(() => undefined);
      }
    }
  }, 90_000);

  it.skipIf(!process.env.KUBE_TEST_DRAIN)(
    'drains a node and waits for its pods to stop',
    async () => {
      const nodes = await client.list({ group: '', version: 'v1', resource: 'nodes' });
      const node = nodes.refs[0];
      const lines: string[] = [];
      try {
        const result = await client.write(
          { type: 'drain', ref: { ...node, kind: 'Node' }, waitSeconds: 120 },
          line => lines.push(line)
        );
        expect(result.summary).toMatch(/^Cordoned .*: \d+ stopped/);
        expect(lines.some(l => l.includes('has stopped'))).toBe(true);
      } finally {
        await client.write({
          type: 'cordon',
          ref: { ...node, kind: 'Node' },
          unschedulable: false
        });
      }
    },
    180_000
  );
});
