import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { gzipSync } from 'node:zlib';
import { stringify } from 'yaml';
import { KubeClient } from './KubeClient';
import { decodeRelease, encodeRelease } from './helm';
import { FakeApiServer } from '../testing/fakeApiServer';

let server: FakeApiServer;
let client: KubeClient;

const doc = (
  kind: string,
  name: string,
  extra: { metadata?: Record<string, unknown>; [key: string]: unknown } = {},
  apiVersion = 'v1'
) => {
  const { metadata, ...rest } = extra;
  return stringify({ apiVersion, kind, metadata: { name, ...metadata }, ...rest });
};
const manifest = (...docs: string[]) => docs.join('---\n');
const deploy = (image: string) =>
  doc(
    'Deployment',
    'web',
    { spec: { template: { spec: { containers: [{ name: 'c', image }] } } } },
    'apps/v1'
  );

interface Rev {
  version: number;
  status: string;
  manifest: string;
  chartVersion?: string;
  hooks?: object[];
  config?: object;
  values?: object;
}

const release = (r: Rev) => ({
  name: 'web',
  namespace: 'shop',
  version: r.version,
  info: {
    first_deployed: '2026-10-01T00:00:00Z',
    last_deployed: `2026-10-0${r.version}T00:00:00Z`,
    status: r.status,
    description: r.version === 1 ? 'Install complete' : 'Upgrade complete',
    notes: `notes ${r.version}`
  },
  chart: {
    metadata: {
      name: 'web-chart',
      version: r.chartVersion ?? `1.${r.version}.0`,
      appVersion: '2.0'
    },
    values: r.values ?? { replicas: 1, image: { tag: 'a' } }
  },
  config: r.config ?? {},
  manifest: r.manifest,
  hooks: r.hooks ?? []
});

function addRevision(r: Rev, namespace = 'shop', name = 'web') {
  server.add('secrets', {
    type: 'helm.sh/release.v1',
    metadata: {
      name: `sh.helm.release.v1.${name}.v${r.version}`,
      namespace,
      labels: { name, owner: 'helm', status: r.status, version: String(r.version) }
    },
    data: { release: encodeRelease({ ...release(r), name, namespace } as never) }
  });
}

beforeEach(async () => {
  server = new FakeApiServer();
  await server.start();
  client = new KubeClient({ kubeconfig: server.kubeconfig() });
});
afterEach(async () => {
  client.close();
  await server.stop();
});

describe('release decoding limits', () => {
  it('refuses a stream that inflates past the limit instead of filling memory (UAT W-6)', () => {
    // 80 MiB of one byte gzips to about 80 KiB, which fits a Secret and is what a bomb looks like.
    const bomb = gzipSync(Buffer.alloc(80 * 1024 * 1024, 0x20));
    const secret = Buffer.from(bomb.toString('base64')).toString('base64');
    expect(() => decodeRelease(secret)).toThrow();
  });
});

describe('release encoding', () => {
  it('round-trips what Helm stores', () => {
    const original = release({ version: 3, status: 'deployed', manifest: 'a: b' });
    const decoded = decodeRelease(encodeRelease(original as never));
    expect(decoded).toMatchObject({ name: 'web', version: 3 });
    expect(decoded.manifest).toBe('a: b');
  });

  it('reads a release that was not gzipped', () => {
    const json = JSON.stringify(release({ version: 1, status: 'deployed', manifest: 'x: y' }));
    const plain = Buffer.from(Buffer.from(json).toString('base64')).toString('base64');
    expect(decodeRelease(plain).manifest).toBe('x: y');
    const zipped = Buffer.from(gzipSync(json).toString('base64')).toString('base64');
    expect(decodeRelease(zipped).manifest).toBe('x: y');
  });

  it('says so for what is not a release', () => {
    const junk = Buffer.from(Buffer.from('{"a":1}').toString('base64')).toString('base64');
    expect(() => decodeRelease(junk)).toThrow(/not a Helm release/);
    expect(() => decodeRelease('%%%')).toThrow();
  });
});

describe('reading releases', () => {
  beforeEach(() => {
    addRevision({ version: 1, status: 'superseded', manifest: deploy('a') });
    addRevision({
      version: 2,
      status: 'deployed',
      manifest: deploy('b'),
      config: { replicas: 3 },
      values: { replicas: 1, image: { tag: 'a' } }
    });
    addRevision({ version: 1, status: 'deployed', manifest: 'x: y' }, 'other', 'api');
    // A Secret that is not Helm's.
    server.add('secrets', { metadata: { name: 'plain', namespace: 'shop' }, data: {} });
  });

  it('lists the latest revision of each release, from labels and one payload each', async () => {
    const list = await client.helmReleases();
    expect(list.map(r => `${r.namespace}/${r.name}@${r.revision}`)).toEqual([
      'other/api@1',
      'shop/web@2'
    ]);
    expect(list[1]).toMatchObject({
      status: 'deployed',
      chart: 'web-chart',
      chartVersion: '1.2.0',
      appVersion: '2.0',
      description: 'Upgrade complete'
    });
    expect((await client.helmReleases('shop')).map(r => r.name)).toEqual(['web']);
  });

  it('shows values, the merged values, the manifest, notes and the history', async () => {
    const detail = await client.helmRelease('shop', 'web');
    expect(detail).toMatchObject({ revision: 2, notes: 'notes 2' });
    expect(detail.userValues).toBe('replicas: 3\n');
    expect(detail.allValues).toContain('replicas: 3');
    expect(detail.allValues).toContain('tag: a');
    expect(detail.manifest).toContain('image: b');
    expect(detail.history.map(h => [h.revision, h.status])).toEqual([
      [2, 'deployed'],
      [1, 'superseded']
    ]);
    const first = await client.helmRelease('shop', 'web', 1);
    expect(first.manifest).toContain('image: a');
    expect(first.userValues).toBe('{}\n');
  });

  it('never gives the Secret itself, and refuses what is not a release', async () => {
    expect(JSON.stringify(await client.helmRelease('shop', 'web'))).not.toContain(
      'sh.helm.release'
    );
    await expect(client.helmRelease('shop', 'ghost')).rejects.toMatchObject({ status: 404 });
    await expect(client.helmRelease('shop', 'web', 9)).rejects.toThrow(/no revision 9/);
    await expect(client.helmRelease('Bad Name', 'web')).rejects.toThrow(/not a release/);
  });
});

describe('rolling back', () => {
  const rollback = (over: Record<string, unknown> = {}) =>
    client.write({
      type: 'helm-rollback',
      namespace: 'shop',
      release: 'web',
      revision: 1,
      dryRun: false,
      ...over
    } as never);

  beforeEach(() => {
    const keep = doc('ConfigMap', 'data-keep', {
      metadata: { annotations: { 'helm.sh/resource-policy': 'keep' } }
    });
    addRevision({
      version: 1,
      status: 'superseded',
      manifest: manifest(deploy('a'), doc('ConfigMap', 'cfg-old'))
    });
    addRevision({
      version: 2,
      status: 'deployed',
      manifest: manifest(deploy('b'), doc('ConfigMap', 'cfg-new'), keep)
    });
    // The cluster as revision 2 left it.
    server.add(
      'deployments',
      {
        metadata: { name: 'web', namespace: 'shop' },
        spec: { template: { spec: { containers: [{ name: 'c', image: 'b' }] } } }
      },
      'apps'
    );
    server.add('configmaps', { metadata: { name: 'cfg-new', namespace: 'shop' } });
    server.add('configmaps', {
      metadata: {
        name: 'data-keep',
        namespace: 'shop',
        annotations: { 'helm.sh/resource-policy': 'keep' }
      }
    });
  });

  const names = async (resource: string, group = '') =>
    (await client.list({ group, version: 'v1', resource }, { namespace: 'shop' })).refs.map(
      r => r.name
    );

  it('previews what it would do and changes nothing', async () => {
    const plan = await rollback({ dryRun: true });
    expect(plan.summary).toBe(
      'Rolling web back to revision 1 would apply 2, delete 1 and keep 1 objects.'
    );
    expect(plan.details).toEqual([
      'apply Deployment/shop/web',
      'apply ConfigMap/shop/cfg-old',
      'delete ConfigMap/shop/cfg-new',
      'keep ConfigMap/shop/data-keep (resource-policy: keep)'
    ]);
    expect(await names('configmaps')).toEqual(['cfg-new', 'data-keep']);
    expect((await client.helmRelease('shop', 'web')).revision).toBe(2);
  });

  it('applies the old manifest, removes what only the new one had, keeps the kept, and records a revision', async () => {
    const done = await rollback();
    expect(done.summary).toBe(
      'Rolled web back to revision 1 (now revision 3): 2 applied, 1 deleted, 1 kept.'
    );
    expect((await names('configmaps')).sort()).toEqual(['cfg-old', 'data-keep']);
    const deployment = await client.objectText(
      { group: 'apps', version: 'v1', resource: 'deployments', name: 'web', namespace: 'shop' },
      'yaml'
    );
    expect(deployment).toContain('image: a');

    // Helm itself would read the history we left.
    const detail = await client.helmRelease('shop', 'web');
    expect(detail).toMatchObject({ revision: 3, status: 'deployed', description: 'Rollback to 1' });
    expect(detail.history.map(h => [h.revision, h.status])).toEqual([
      [3, 'deployed'],
      [2, 'superseded'],
      [1, 'superseded']
    ]);
    expect(detail.manifest).toContain('image: a');
  });

  it('keeps an object someone marked to keep on the cluster, though the manifest did not', async () => {
    server.update('configmaps', 'shop', 'cfg-new', o => {
      o.metadata.annotations = { 'helm.sh/resource-policy': 'keep' };
    });
    const plan = await rollback({ dryRun: true });
    expect(plan.details).toContain('keep ConfigMap/shop/cfg-new (resource-policy: keep)');
    await rollback();
    expect((await names('configmaps')).sort()).toEqual(['cfg-new', 'cfg-old', 'data-keep']);
  });

  it('finds out a delete is forbidden before applying anything', async () => {
    server.deleteRefusal = 'forbidden: cannot delete configmaps';
    await expect(rollback()).rejects.toThrow(/could not be removed, so nothing was changed/);
    // Nothing was applied: the old configmap was not created, the deployment still runs revision 2's image.
    expect((await names('configmaps')).sort()).toEqual(['cfg-new', 'data-keep']);
    expect(
      await client.objectText(
        { group: 'apps', version: 'v1', resource: 'deployments', name: 'web', namespace: 'shop' },
        'yaml'
      )
    ).toContain('image: b');
    expect((await client.helmRelease('shop', 'web')).revision).toBe(2);
  });

  it('refuses an uninstalled release', async () => {
    addRevision({ version: 3, status: 'uninstalled', manifest: deploy('c') });
    await expect(rollback()).rejects.toThrow(/uninstalled and cannot be rolled back/);
  });

  it('rolls back even when the current revision has an object of a kind the cluster lost', async () => {
    addRevision({
      version: 3,
      status: 'deployed',
      manifest: manifest(deploy('b'), doc('Gone', 'x', {}, 'example.org/v1'))
    });
    const done = await rollback({ revision: 1 });
    expect(done.summary).toContain('now revision 4');
  });

  it('reads every revision of a busy release, though they list in name order', async () => {
    for (let version = 3; version <= 120; version++) {
      addRevision({
        version,
        status: version === 120 ? 'deployed' : 'superseded',
        manifest: deploy('b')
      });
    }
    const detail = await client.helmRelease('shop', 'web');
    expect(detail.revision).toBe(120);
    expect(detail.history).toHaveLength(120);
  });

  it('refuses a release with rollback hooks, and says to use helm', async () => {
    addRevision({
      version: 3,
      status: 'deployed',
      manifest: deploy('c'),
      hooks: [{ name: 'migrate', kind: 'Job', events: ['pre-rollback'] }]
    });
    await expect(rollback({ revision: 1 })).rejects.toThrow(
      /rollback hooks \(migrate\).*helm rollback web 1/
    );
  });

  it('refuses the current revision, a missing one, and a release that is busy', async () => {
    await expect(rollback({ revision: 2 })).rejects.toThrow(/current revision already/);
    await expect(rollback({ revision: 7 })).rejects.toThrow(/no revision 7/);
    await expect(rollback({ release: 'ghost' })).rejects.toMatchObject({ status: 404 });
    addRevision({ version: 3, status: 'pending-upgrade', manifest: deploy('c') });
    await expect(rollback()).rejects.toThrow(/busy/);
  });

  it('changes nothing when the cluster would not take one of the objects', async () => {
    // Revision 1 of another release names a kind this cluster does not have.
    addRevision(
      {
        version: 1,
        status: 'superseded',
        manifest: manifest(
          deploy('a'),
          doc('ConfigMap', 'cfg-bad'),
          doc('Nope', 'x', {}, 'example.org/v1')
        )
      },
      'shop',
      'bad'
    );
    addRevision({ version: 2, status: 'deployed', manifest: deploy('b') }, 'shop', 'bad');
    await expect(rollback({ release: 'bad' })).rejects.toThrow(/does not know Nope/);
    expect(await names('configmaps')).toEqual(['cfg-new', 'data-keep']);
    expect((await client.helmRelease('shop', 'bad')).revision).toBe(2);
  });
});
