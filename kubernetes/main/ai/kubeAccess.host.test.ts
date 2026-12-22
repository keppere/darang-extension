import { readFileSync, readdirSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import type {
  KubeResourceInfo,
  KubeStreamEvent,
  KubeTableResult,
  KubeWriteAction,
  KubeWriteResult
} from '@ext/kubernetes/shared/types';
import { KubeApiError } from '../client/errors';
import { IN_PROCESS_OWNER } from '../inProcess';
import { maskKubectlOutput, maskManifestText } from './kubeRedact';
import {
  KubeAccessError,
  createKubeAccess,
  matchResource,
  toAccessError,
  type KubeAccess,
  type KubeClusterHandle,
  type KubeSessionPort
} from './kubeAccess';
import { errorMessage } from '@shared/utils/errors';

// ── fixtures ──

const info = (over: Partial<KubeResourceInfo> & Pick<KubeResourceInfo, 'resource' | 'kind'>) =>
  ({
    group: '',
    version: 'v1',
    singular: over.kind.toLowerCase(),
    namespaced: true,
    verbs: ['get', 'list'],
    shortNames: [],
    ...over
  }) satisfies KubeResourceInfo;

const RESOURCES: KubeResourceInfo[] = [
  info({ resource: 'pods', kind: 'Pod', shortNames: ['po'] }),
  info({ resource: 'secrets', kind: 'Secret' }),
  info({ resource: 'configmaps', kind: 'ConfigMap', shortNames: ['cm'] }),
  info({ resource: 'nodes', kind: 'Node', namespaced: false, shortNames: ['no'] }),
  info({ resource: 'events', kind: 'Event', shortNames: ['ev'] }),
  info({ group: 'apps', resource: 'deployments', kind: 'Deployment', shortNames: ['deploy'] }),
  info({
    group: 'events.k8s.io',
    version: 'v1',
    resource: 'events',
    kind: 'Event',
    singular: 'event'
  })
];

const table = (names: string[], extra: Partial<KubeTableResult> = {}): KubeTableResult => ({
  resource: RESOURCES[0],
  columns: [
    { name: 'Name', type: 'string', priority: 0 },
    { name: 'Status', type: 'string', priority: 0 }
  ],
  rows: names.map(n => [n, 'Running']),
  refs: names.map(n => ({
    group: '',
    version: 'v1',
    resource: 'pods',
    namespace: 'shop',
    name: n
  })),
  ...extra
});

const POD_JSON = JSON.stringify({
  metadata: { name: 'api-1', namespace: 'shop' },
  spec: { containers: [{ name: 'api' }, { name: 'sidecar' }] }
});

const SECRET_WITH_VALUES = `apiVersion: v1
kind: Secret
metadata:
  name: db
  namespace: shop
  annotations:
    kubectl.kubernetes.io/last-applied-configuration: '{"data":{"password":"aHVudGVyMg=="}}'
data:
  password: aHVudGVyMg==
  user: YWRtaW4=
stringData:
  note: hunter2-in-clear
`;

type Handler = (method: string, params: unknown) => unknown;

/** A stream script: called with the sink right after the stream is started. */
type Script = (sink: (event: KubeStreamEvent) => void, spec: unknown) => void;

function setup(
  options: {
    handler?: Handler;
    script?: Script;
    cluster?: Partial<Omit<KubeClusterHandle, 'sessions'>>;
    startRejects?: Error;
  } = {}
) {
  const requests: Array<{ method: string; params: unknown }> = [];
  const handler: Handler =
    options.handler ??
    ((method, params) => {
      if (method === 'discover') return RESOURCES;
      if (method === 'object' && (params as { ref: { name: string } }).ref.name === 'api-1')
        return POD_JSON;
      throw new Error(`unexpected ${method}`);
    });
  const stopped: string[] = [];
  const started: Array<{ spec: unknown; owner: number }> = [];
  const sessions = {
    request: vi.fn(async (_id: string, method: string, params?: unknown) => {
      requests.push({ method, params });
      return handler(method, params);
    }),
    startStream: vi.fn(
      async (
        _id: string,
        owner: number,
        spec: unknown,
        sink?: (event: KubeStreamEvent) => void
      ) => {
        if (options.startRejects) throw options.startRejects;
        started.push({ spec, owner });
        const streamId = `stream-${started.length}`;
        if (sink && options.script) queueMicrotask(() => options.script!(sink, spec));
        return streamId;
      }
    ),
    stopStream: vi.fn(async (_id: string, _owner: number, streamId: string) => {
      stopped.push(streamId);
    }),
    write: vi.fn(
      async (_id: string, _owner: number, _action: KubeWriteAction): Promise<KubeWriteResult> => ({
        summary: 'done'
      })
    )
  };
  const release = vi.fn();
  const kubectlRuns: string[][] = [];
  const cluster: KubeClusterHandle = {
    sessions: sessions as unknown as KubeSessionPort,
    name: 'staging-eu',
    environment: 'staging',
    readOnly: false,
    kubectlEnabled: () => true,
    startKubectl: async (args, onEvent) => {
      kubectlRuns.push(args);
      if (options.script) queueMicrotask(() => options.script!(onEvent, { kubectl: args }));
      return { stop: vi.fn() };
    },
    release,
    ...options.cluster
  };
  return { sessions, cluster, requests, stopped, started, release, kubectlRuns };
}

async function open(options: Parameters<typeof setup>[0] = {}) {
  const env = setup(options);
  const result = await createKubeAccess('c1', {
    open: async () => ({ ok: true, cluster: env.cluster })
  });
  if (!result.ok) throw new Error('could not open');
  return { ...env, access: result.access as KubeAccess };
}

const sid = 'stream';
const out = (data: string, channel?: 'stdout' | 'stderr'): KubeStreamEvent => ({
  id: 'c1',
  streamId: sid,
  kind: 'data',
  data,
  ...(channel ? { channel } : {})
});
const done = (extra: { exitCode?: number; reason?: string } = {}): KubeStreamEvent => ({
  id: 'c1',
  streamId: sid,
  kind: 'end',
  ...extra
});

const code = async (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (err: unknown) => (err instanceof KubeAccessError ? err : (err as Error))
  );

// ── opening ──

describe('createKubeAccess', () => {
  it('passes a failure to open straight through', async () => {
    for (const kind of ['needs-user', 'locked', 'unreachable', 'not-found'] as const) {
      const result = await createKubeAccess('c1', {
        open: async () => ({ ok: false, kind, error: 'because' })
      });
      expect(result).toEqual({ ok: false, kind, error: 'because' });
    }
  });

  it('exposes the cluster facts', async () => {
    const { access } = await open({ cluster: { environment: 'production', readOnly: true } });
    expect(access).toMatchObject({
      clusterId: 'c1',
      name: 'staging-eu',
      environment: 'production',
      readOnly: true
    });
  });

  it('never asks the worker to reveal a Secret value: the method is not in any source file of this folder', () => {
    const folder = new URL('./', import.meta.url);
    const sources = readdirSync(folder).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(sources).toEqual(
      expect.arrayContaining(['kubeAccess.ts', 'kubeAccessDeps.ts', 'kubeTools.ts'])
    );
    for (const file of sources) {
      const source = readFileSync(new URL(file, folder), 'utf8');
      expect(source, file).not.toMatch(/['"`]reveal['"`]/);
      // The IPC handlers, where the page's reveal is, are not reachable from here.
      expect(source, file).not.toMatch(/['"`]\.\.\/handlers['"`]/);
    }
  });
});

describe('matchResource', () => {
  it('finds a kind by plural, singular, kind, short name and group', () => {
    expect(matchResource(RESOURCES, 'pods')?.resource).toBe('pods');
    expect(matchResource(RESOURCES, 'Pod')?.resource).toBe('pods');
    expect(matchResource(RESOURCES, 'po')?.resource).toBe('pods');
    expect(matchResource(RESOURCES, 'deploy')?.group).toBe('apps');
    expect(matchResource(RESOURCES, 'deployments.apps')?.resource).toBe('deployments');
    expect(matchResource(RESOURCES, 'deployments.batch')).toBeUndefined();
    expect(matchResource(RESOURCES, 'nope')).toBeUndefined();
  });

  it('prefers the core group when a name is served twice', () => {
    expect(matchResource(RESOURCES, 'events')?.group).toBe('');
    expect(matchResource(RESOURCES, 'events.events.k8s.io')?.group).toBe('events.k8s.io');
  });
});

describe('toAccessError', () => {
  it('maps the cluster’s answers to codes', () => {
    expect(toAccessError(new KubeApiError('x', 404)).code).toBe('not-found');
    expect(toAccessError(new KubeApiError('x', 403)).code).toBe('forbidden');
    expect(toAccessError(new KubeApiError('x', 401)).code).toBe('forbidden');
    expect(toAccessError(new KubeApiError('x', undefined, 'ETIMEDOUT')).code).toBe('timeout');
    expect(toAccessError(new KubeApiError('x', undefined, 'ECONNREFUSED')).code).toBe(
      'unreachable'
    );
    expect(toAccessError(new KubeApiError('x', 503)).code).toBe('unreachable');
    expect(toAccessError(new KubeApiError('x', 500)).code).toBe('cluster-error');
    expect(
      toAccessError(new KubeApiError('This cluster is read-only, so a shell is not allowed.')).code
    ).toBe('read-only');
    expect(toAccessError(new Error('boom')).code).toBe('cluster-error');
  });
});

// ── reads ──

describe('namespaces and list', () => {
  it('sorts namespaces', async () => {
    const { access } = await open({ handler: () => ['kube-system', 'default', 'shop'] });
    expect(await access.namespaces()).toEqual(['default', 'kube-system', 'shop']);
  });

  it('resolves the kind, lists a table and never asks for whole objects', async () => {
    const { access, requests } = await open({
      handler: method =>
        method === 'discover' ? RESOURCES : table(['api-1', 'api-2'], { continue: 'tok' })
    });
    const result = await access.list({
      kind: 'po',
      namespace: 'shop',
      labelSelector: 'app=api',
      limit: 9999
    });
    expect(requests.find(r => r.method === 'list')?.params).toEqual({
      key: { group: '', version: 'v1', resource: 'pods' },
      options: { namespace: 'shop', limit: 500, labelSelector: 'app=api' }
    });
    expect(JSON.stringify(requests)).not.toContain('withObjects');
    expect(result).toMatchObject({
      resource: { resource: 'pods', kind: 'Pod', namespaced: true },
      namespace: 'shop',
      columns: ['Name', 'Status'],
      truncated: true
    });
    expect(result.items).toEqual([
      { name: 'api-1', namespace: 'shop', cells: ['api-1', 'Running'] },
      { name: 'api-2', namespace: 'shop', cells: ['api-2', 'Running'] }
    ]);
  });

  it('defaults the page to 100, drops the namespace of a cluster-wide kind, and masks cells', async () => {
    const rows = table(['n1'], { remaining: 4 });
    rows.rows = [['n1', 'password=hunter2']];
    const { access, requests } = await open({
      handler: method => (method === 'discover' ? RESOURCES : rows)
    });
    const result = await access.list({ kind: 'nodes', namespace: 'shop' });
    expect(requests.find(r => r.method === 'list')?.params).toMatchObject({
      options: { namespace: undefined, limit: 100 }
    });
    expect(result.truncated).toBe(true);
    expect(result.remaining).toBe(4);
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });

  it('lists Secrets as the worker gives them (names, no values)', async () => {
    const { access } = await open({
      handler: method => (method === 'discover' ? RESOURCES : table(['db']))
    });
    const result = await access.list({ kind: 'secrets', namespace: 'shop' });
    expect(result.resource.kind).toBe('Secret');
  });

  it('says what kinds exist when one is unknown, and refuses bad input before asking', async () => {
    const { access, requests } = await open();
    const err = await code(access.list({ kind: 'widgets' }));
    expect(err).toMatchObject({ code: 'not-found' });
    expect((err as KubeAccessError).message).toContain('pods');
    expect((err as KubeAccessError).detail.candidates).toContain('deployments');
    expect(await code(access.list({ kind: 'pods', namespace: 'Bad Name' }))).toMatchObject({
      code: 'invalid'
    });
    expect(await code(access.list({ kind: 'pods', labelSelector: 'bad\u0000' }))).toMatchObject({
      code: 'invalid'
    });
    expect(requests.some(r => r.method === 'list')).toBe(false);
  });

  it('runs discovery once for several calls', async () => {
    const { access, requests } = await open({
      handler: method => (method === 'discover' ? RESOURCES : table(['a']))
    });
    await access.list({ kind: 'pods' });
    await access.list({ kind: 'cm' });
    expect(requests.filter(r => r.method === 'discover')).toHaveLength(1);
  });
});

describe('get and describe', () => {
  it('masks a Secret even if the worker sent its values', async () => {
    const { access, requests } = await open({
      handler: method => (method === 'discover' ? RESOURCES : SECRET_WITH_VALUES)
    });
    const result = await access.get({
      kind: 'secret',
      name: 'db',
      namespace: 'shop',
      format: 'yaml'
    });
    expect(result.text).toContain('password: <redacted>');
    expect(result.text).toContain('user: <redacted>');
    for (const leaked of ['aHVudGVyMg', 'YWRtaW4', 'hunter2'])
      expect(result.text).not.toContain(leaked);
    expect(result.masked).toBeGreaterThan(0);
    expect(requests.some(r => r.method === ('reveal' as string))).toBe(false);
  });

  it('masks a Secret in JSON as well', async () => {
    const json = JSON.stringify({
      kind: 'Secret',
      metadata: { name: 'db' },
      data: { token: 'c2VjcmV0' }
    });
    const { access } = await open({
      handler: method => (method === 'discover' ? RESOURCES : json)
    });
    const result = await access.get({
      kind: 'secrets',
      name: 'db',
      namespace: 'shop',
      format: 'json'
    });
    expect(JSON.parse(result.text).data.token).toBe('<redacted>');
    expect(result.text).not.toContain('c2VjcmV0');
  });

  it('masks ConfigMap values and a container’s env and arguments', async () => {
    const cm = `kind: ConfigMap
metadata:
  name: app
data:
  LOG_LEVEL: debug
  db_password: s3cret
  app.properties: |
    url=jdbc:postgresql://db/app
    api_key=abcdef123456
`;
    const pod = JSON.stringify({
      kind: 'Pod',
      metadata: {
        name: 'api-1',
        annotations: { 'kubectl.kubernetes.io/last-applied-configuration': '{"env":"x"}' }
      },
      spec: {
        containers: [
          {
            name: 'api',
            args: ['--password=hunter2', '--port=80'],
            env: [
              { name: 'DB_PASSWORD', value: 'hunter2' },
              { name: 'REGION', value: 'eu' },
              { name: 'URL', value: 'postgres://app:hunter2@db/app' },
              { name: 'FROM_SECRET', valueFrom: { secretKeyRef: { name: 'db', key: 'pw' } } }
            ]
          }
        ]
      }
    });
    const { access } = await open({
      handler: (method, params) =>
        method === 'discover'
          ? RESOURCES
          : (params as { ref: { name: string } }).ref.name === 'app'
            ? cm
            : pod
    });
    const config = await access.get({ kind: 'cm', name: 'app', namespace: 'shop', format: 'yaml' });
    expect(config.text).toContain('LOG_LEVEL: debug');
    expect(config.text).toContain('db_password: "[redacted]"');
    expect(config.text).not.toContain('s3cret');
    expect(config.text).not.toContain('abcdef123456');

    const live = await access.get({ kind: 'pod', name: 'web', namespace: 'shop', format: 'json' });
    const parsed = JSON.parse(live.text);
    const container = parsed.spec.containers[0];
    expect(container.env[0].value).toBe('[redacted]');
    expect(container.env[1].value).toBe('eu');
    expect(container.env[2].value).not.toContain('hunter2');
    expect(container.env[3].valueFrom.secretKeyRef.key).toBe('pw');
    expect(container.args).toEqual(['--password=[redacted]', '--port=80']);
    expect(parsed.metadata.annotations['kubectl.kubernetes.io/last-applied-configuration']).toBe(
      '<redacted>'
    );
  });

  it('caps a very long object and says so', async () => {
    const big = `kind: ConfigMap\nmetadata:\n  name: big\ndata:\n  blob: ${'x'.repeat(300_000)}\n`;
    const { access } = await open({ handler: method => (method === 'discover' ? RESOURCES : big) });
    const result = await access.get({ kind: 'cm', name: 'big', namespace: 'shop', format: 'yaml' });
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(128 * 1024);
  });

  it('needs a namespace for a namespaced kind and a valid name', async () => {
    const { access } = await open();
    expect(await code(access.get({ kind: 'pods', name: 'api-1', format: 'yaml' }))).toMatchObject({
      code: 'invalid'
    });
    expect(
      await code(access.get({ kind: 'pods', name: '../x', namespace: 'shop', format: 'yaml' }))
    ).toMatchObject({
      code: 'invalid'
    });
    const nodes = await open({
      handler: method => (method === 'discover' ? RESOURCES : 'kind: Node\nmetadata:\n  name: n1\n')
    });
    expect(
      (await nodes.access.get({ kind: 'nodes', name: 'n1', format: 'yaml' })).ref
    ).toMatchObject({ name: 'n1' });
  });

  it('describe returns the object with its events, and keeps the object when events fail', async () => {
    const good = await open({
      handler: method =>
        method === 'discover'
          ? RESOURCES
          : method === 'events'
            ? table(['e1'])
            : 'kind: Pod\nmetadata:\n  name: api-1\n'
    });
    const described = await good.access.describe({
      kind: 'pods',
      name: 'api-1',
      namespace: 'shop'
    });
    expect(described.object.text).toContain('kind: Pod');
    expect(described.events?.items).toHaveLength(1);
    expect(good.requests.find(r => r.method === 'events')?.params).toMatchObject({
      ref: { resource: 'pods', kind: 'Pod', namespace: 'shop', name: 'api-1' }
    });

    const bad = await open({
      handler: method => {
        if (method === 'discover') return RESOURCES;
        if (method === 'events') throw new KubeApiError('Not allowed (403)', 403);
        return 'kind: Pod\nmetadata:\n  name: api-1\n';
      }
    });
    const partial = await bad.access.describe({ kind: 'pods', name: 'api-1', namespace: 'shop' });
    expect(partial.events).toBeUndefined();
    expect(partial.eventsError).toContain('403');
    expect(partial.object.text).toContain('kind: Pod');
  });
});

describe('events, metrics, rbac, helm', () => {
  it('lists a namespace’s events through list and keeps the newest', async () => {
    const names = Array.from({ length: 80 }, (_, i) => `e${i}`);
    const { access, requests } = await open({
      handler: method => (method === 'discover' ? RESOURCES : table(names))
    });
    const result = await access.events({ namespace: 'shop' });
    expect(requests.find(r => r.method === 'list')?.params).toMatchObject({
      key: { group: '', resource: 'events' },
      options: { namespace: 'shop' }
    });
    expect(result.items).toHaveLength(50);
    expect(result.items.at(-1)?.name).toBe('e79');
    expect(result.truncated).toBe(true);
  });

  it('asks the worker for the events of one object', async () => {
    const { access, requests } = await open({
      handler: method => (method === 'discover' ? RESOURCES : table(['e1']))
    });
    await access.events({ namespace: 'shop', involved: { kind: 'pod', name: 'api-1' } });
    expect(requests.find(r => r.method === 'events')?.params).toMatchObject({
      ref: { kind: 'Pod', name: 'api-1', namespace: 'shop' }
    });
  });

  it('sorts metrics by CPU and caps the rows', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => ({
      namespace: 'shop',
      name: `p${i}`,
      cpuMilli: i,
      memoryBytes: 1
    }));
    const { access } = await open({
      handler: () => ({ kind: 'pods', available: true, readAt: 1, rows })
    });
    const result = await access.metrics({ kind: 'pods', namespace: 'shop' });
    expect(result.rows).toHaveLength(200);
    expect(result.rows[0].name).toBe('p249');
    expect(result).toMatchObject({ total: 250, truncated: true, available: true });
    expect(await code(access.metrics({ kind: 'secrets' as 'pods' }))).toMatchObject({
      code: 'invalid'
    });
  });

  it('keeps the reason when there is no metrics-server', async () => {
    const { access } = await open({
      handler: () => ({
        kind: 'nodes',
        available: false,
        reason: 'No metrics-server',
        readAt: 1,
        rows: []
      })
    });
    expect(await access.metrics({ kind: 'nodes' })).toMatchObject({
      available: false,
      reason: 'No metrics-server',
      rows: []
    });
  });

  it('splits resource, group and subresource for an RBAC check', async () => {
    const { access, requests } = await open({
      handler: method => (method === 'discover' ? RESOURCES : { allowed: true })
    });
    await access.rbacCan({ verb: 'get', resource: 'pods/log', namespace: 'shop' });
    await access.rbacCan({ verb: 'delete', resource: 'deployments.apps' });
    await access.rbacCan({ verb: 'list', resource: 'deployments' });
    const checks = requests
      .filter(r => r.method === 'rbac-can')
      .map(r => (r.params as { check: unknown }).check);
    expect(checks).toEqual([
      { verb: 'get', group: '', resource: 'pods', subresource: 'log', namespace: 'shop' },
      { verb: 'delete', group: 'apps', resource: 'deployments' },
      { verb: 'list', group: 'apps', resource: 'deployments' }
    ]);
    expect(await code(access.rbacCan({ verb: 'get; rm', resource: 'pods' }))).toMatchObject({
      code: 'invalid'
    });
  });

  it('lists Helm releases, capped', async () => {
    const releases = Array.from({ length: 230 }, (_, i) => ({ name: `r${i}`, namespace: 'shop' }));
    const { access } = await open({ handler: () => releases });
    const result = await access.helmReleases('shop');
    expect(result.releases).toHaveLength(200);
    expect(result.truncated).toBe(true);
  });
});

// ── logs ──

describe('logs', () => {
  it('reads the last 200 lines of the pod’s first container, with the stream owned by main and stopped', async () => {
    const { access, started, stopped } = await open({
      script: sink => {
        sink(out('line 1\nline 2 token=abc123secret\n'));
        sink(done());
      }
    });
    const result = await access.logs({ namespace: 'shop', pod: 'api-1' });
    expect(started).toHaveLength(1);
    expect(started[0].owner).toBe(IN_PROCESS_OWNER);
    expect(started[0].spec).toEqual({
      type: 'logs',
      pod: { namespace: 'shop', name: 'api-1' },
      options: {
        container: 'api',
        follow: false,
        previous: false,
        timestamps: false,
        tailLines: 200
      }
    });
    expect(result).toMatchObject({
      container: 'api',
      containers: ['api', 'sidecar'],
      lines: 2,
      truncated: false,
      endedBy: 'completed'
    });
    expect(result.text).toContain('line 1');
    expect(result.text).not.toContain('abc123secret');
    expect(stopped).toEqual(['stream-1']);
  });

  it('honours the pod’s default-container annotation and an explicit container', async () => {
    const annotated = JSON.stringify({
      metadata: { annotations: { 'kubectl.kubernetes.io/default-container': 'sidecar' } },
      spec: { containers: [{ name: 'api' }, { name: 'sidecar' }] }
    });
    const env = await open({
      handler: method => (method === 'discover' ? RESOURCES : annotated),
      script: sink => sink(done())
    });
    expect((await env.access.logs({ namespace: 'shop', pod: 'api-1' })).container).toBe('sidecar');
    const explicit = await env.access.logs({
      namespace: 'shop',
      pod: 'api-1',
      container: 'api',
      tailLines: 99999,
      previous: true,
      sinceSeconds: 60,
      timestamps: true
    });
    expect(explicit.container).toBe('api');
    expect(env.started.at(-1)?.spec).toMatchObject({
      options: {
        container: 'api',
        previous: true,
        timestamps: true,
        tailLines: 5000,
        sinceSeconds: 60
      }
    });
  });

  it('keeps the newest 64 KB and flags the cut', async () => {
    const lines = Array.from(
      { length: 3000 },
      (_, i) => `line ${String(i).padStart(5, '0')} ${'x'.repeat(40)}\n`
    );
    const { access, stopped } = await open({
      script: sink => {
        sink(out(lines.join('')));
        sink(done());
      }
    });
    const result = await access.logs({ namespace: 'shop', pod: 'api-1', container: 'api' });
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(64 * 1024);
    expect(result.truncated).toBe(true);
    expect(result.text).toContain('line 02999');
    expect(result.text).not.toContain('line 00000');
    expect(stopped).toHaveLength(1);
  });

  it('does not mask when asked not to', async () => {
    const { access } = await open({
      script: sink => {
        sink(out('password=hunter2\n'));
        sink(done());
      }
    });
    const result = await access.logs({
      namespace: 'shop',
      pod: 'api-1',
      container: 'api',
      redact: false
    });
    expect(result.text).toContain('hunter2');
  });

  it('reports a pod that is not there as not-found, and the stream never started', async () => {
    const { access, started } = await open({
      handler: method => {
        if (method === 'discover') return RESOURCES;
        throw new KubeApiError('pods "ghost" not found', 404);
      }
    });
    expect(await code(access.logs({ namespace: 'shop', pod: 'ghost' }))).toMatchObject({
      code: 'not-found'
    });
    expect(started).toHaveLength(0);
  });

  it('refuses a bad pod or container name', async () => {
    const { access } = await open();
    expect(
      await code(access.logs({ namespace: 'shop', pod: 'Bad_Pod', container: 'api' }))
    ).toMatchObject({
      code: 'invalid'
    });
    expect(
      await code(access.logs({ namespace: 'shop', pod: 'api-1', container: 'A B' }))
    ).toMatchObject({
      code: 'invalid'
    });
  });

  it('can be aborted by the caller, which stops the stream', async () => {
    const controller = new AbortController();
    const { access, stopped } = await open({ script: () => undefined });
    const run = access.logs({
      namespace: 'shop',
      pod: 'api-1',
      container: 'api',
      signal: controller.signal
    });
    await vi.waitFor(() => expect(controller).toBeDefined());
    await new Promise(r => setTimeout(r, 10));
    controller.abort();
    expect(await run).toMatchObject({ endedBy: 'aborted' });
    expect(stopped).toEqual(['stream-1']);
  });
});

// ── exec ──

describe('exec', () => {
  it('runs a command without a terminal and returns both outputs and the exit code', async () => {
    const { access, started, stopped } = await open({
      script: sink => {
        sink(out('hello\n', 'stdout'));
        sink(out('careful\n', 'stderr'));
        sink(done({ exitCode: 2 }));
      }
    });
    const result = await access.exec({
      namespace: 'shop',
      pod: 'api-1',
      container: 'api',
      command: ['ls', '/tmp']
    });
    expect(started[0].owner).toBe(IN_PROCESS_OWNER);
    expect(started[0].spec).toEqual({
      type: 'exec',
      pod: { namespace: 'shop', name: 'api-1' },
      options: { container: 'api', command: ['ls', '/tmp'], cols: 80, rows: 24, tty: false }
    });
    expect(result).toMatchObject({
      stdout: 'hello\n',
      stderr: 'careful\n',
      exitCode: 2,
      endedBy: 'completed',
      timedOut: false,
      truncated: { stdout: false, stderr: false }
    });
    expect(stopped).toEqual(['stream-1']);
  });

  it('splits a string into words and never through a shell', async () => {
    const { access, started } = await open({ script: sink => sink(done({ exitCode: 0 })) });
    await access.exec({
      namespace: 'shop',
      pod: 'api-1',
      container: 'api',
      command: 'cat "/etc/my file" | head'
    });
    expect((started[0].spec as { options: { command: string[] } }).options.command).toEqual([
      'cat',
      '/etc/my file',
      '|',
      'head'
    ]);
  });

  it('keeps 64 KB per stream and stops the command when it floods', async () => {
    const { access, stopped } = await open({
      script: sink => {
        sink(out('y'.repeat(100_000), 'stdout'));
      }
    });
    const result = await access.exec({
      namespace: 'shop',
      pod: 'api-1',
      container: 'api',
      command: ['yes']
    });
    expect(result).toMatchObject({ endedBy: 'cap', truncated: { stdout: true, stderr: false } });
    expect(Buffer.byteLength(result.stdout)).toBe(64 * 1024);
    expect(result.exitCode).toBeUndefined();
    expect(stopped).toHaveLength(1);
  });

  it('times out (clamped to between 1 and 120 s) and stops the stream', async () => {
    vi.useFakeTimers();
    try {
      const { access, stopped } = await open({ script: () => undefined });
      const run = access.exec({
        namespace: 'shop',
        pod: 'api-1',
        container: 'api',
        command: ['sleep', '999'],
        timeoutMs: 10_000_000
      });
      await vi.advanceTimersByTimeAsync(119_000);
      expect(stopped).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1_500);
      const result = await run;
      expect(result).toMatchObject({ endedBy: 'timeout', timedOut: true });
      expect(result.exitCode).toBeUndefined();
      expect(stopped).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('defaults to a 30 s deadline', async () => {
    vi.useFakeTimers();
    try {
      const { access } = await open({ script: () => undefined });
      const run = access.exec({
        namespace: 'shop',
        pod: 'api-1',
        container: 'api',
        command: ['sleep', '5']
      });
      await vi.advanceTimersByTimeAsync(30_100);
      expect((await run).timedOut).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses on a read-only cluster before anything starts', async () => {
    const { access, started } = await open({ cluster: { readOnly: true } });
    const err = await code(
      access.exec({ namespace: 'shop', pod: 'api-1', container: 'api', command: ['ls'] })
    );
    expect(err).toMatchObject({ code: 'read-only' });
    expect(started).toHaveLength(0);
  });

  it('asks for the cluster’s name on production, and passes what the person typed', async () => {
    const { access, started } = await open({
      cluster: { environment: 'production', name: 'prod-eu' },
      script: sink => sink(done({ exitCode: 0 }))
    });
    const args = { namespace: 'shop', pod: 'api-1', container: 'api', command: ['ls'] };
    const err = (await code(access.exec(args))) as KubeAccessError;
    expect(err).toMatchObject({ code: 'confirm-required', detail: { confirmWith: 'prod-eu' } });
    expect(await code(access.exec({ ...args, confirm: 'staging' }))).toMatchObject({
      code: 'confirm-required'
    });
    expect(started).toHaveLength(0);
    expect(await access.exec({ ...args, confirm: ' prod-eu ' })).toMatchObject({ exitCode: 0 });
    expect(started).toHaveLength(1);
  });

  it('maps a refusal by the worker and a connection that drops', async () => {
    const refused = await open({
      startRejects: new KubeApiError('This cluster is read-only, so a shell is not allowed.')
    });
    expect(
      await code(
        refused.access.exec({ namespace: 'shop', pod: 'api-1', container: 'api', command: ['ls'] })
      )
    ).toMatchObject({ code: 'read-only' });

    const gone = await open({
      startRejects: new KubeApiError(
        'Could not run the command: Unexpected server response: 404',
        404
      )
    });
    expect(
      await code(
        gone.access.exec({ namespace: 'shop', pod: 'ghost', container: 'api', command: ['ls'] })
      )
    ).toMatchObject({ code: 'not-found' });

    const dropped = await open({
      script: sink => sink(done({ reason: 'The connection to this cluster was closed.' }))
    });
    expect(
      await dropped.access.exec({
        namespace: 'shop',
        pod: 'api-1',
        container: 'api',
        command: ['ls']
      })
    ).toMatchObject({ endedBy: 'error', error: 'The connection to this cluster was closed.' });
  });

  it('validates the command and masks credentials in its output', async () => {
    const { access } = await open({
      script: sink => {
        sink(out('DB_PASSWORD=hunter2\n'));
        sink(done({ exitCode: 0 }));
      }
    });
    const args = { namespace: 'shop', pod: 'api-1', container: 'api' };
    expect(await code(access.exec({ ...args, command: [] }))).toMatchObject({ code: 'invalid' });
    expect(await code(access.exec({ ...args, command: Array(17).fill('x') }))).toMatchObject({
      code: 'invalid'
    });
    const result = await access.exec({ ...args, command: ['env'] });
    expect(result.stdout).not.toContain('hunter2');
  });
});

// ── kubectl ──

describe('what the card and the output say (agy review B and C)', () => {
  it('reads a manifest of any indentation, flow style and several documents (C3)', async () => {
    const { access } = await open();
    const yaml = [
      'kind: ConfigMap',
      'metadata:',
      '  name: ok',
      '---',
      'apiVersion: rbac.authorization.k8s.io/v1',
      'kind: ClusterRoleBinding',
      'metadata:',
      '    name: root',
      '---',
      'kind: Service',
      'metadata: { name: svc, namespace: other }',
      ''
    ].join('\n');
    const d = access.describeWrite({ type: 'create', yaml, namespace: 'shop', dryRun: true });
    expect(d.targets).toEqual([
      'configmap shop/ok',
      'clusterrolebinding shop/root',
      'service other/svc'
    ]);
  });

  it('keeps stderr in what kubectl returns, masked (C5)', async () => {
    const { access } = await open({
      script: sink => {
        sink(out('Error from server (Forbidden): token: abcdef0123456789\n', 'stderr'));
        sink(done({ exitCode: 1 }));
      }
    });
    const result = await access.kubectl(['get', 'pods']);
    expect(result.output).toContain('Forbidden');
    expect(result.output).not.toContain('abcdef0123456789');
  });
});

describe('kubeRedact: scalars and several documents (B4, B5)', () => {
  it('masks an unquoted numeric or boolean credential in env and ConfigMap data', () => {
    const yaml = [
      'kind: Deployment',
      'spec:',
      '  template:',
      '    spec:',
      '      containers:',
      '        - name: a',
      '          env:',
      '            - name: PIN',
      '              value: 1',
      '            - name: DB_PASSWORD',
      '              value: 123456',
      '            - name: AUTH_ENABLED',
      '              value: true',
      '---',
      'kind: ConfigMap',
      'data:',
      '  api_token: 987654321',
      '  replicas: 3',
      ''
    ].join('\n');
    const out = maskManifestText(yaml).text;
    expect(out).not.toContain('123456');
    expect(out).not.toContain('987654321');
    expect(out).not.toMatch(/AUTH_ENABLED\s+value: true/);
    expect(out).toContain('replicas: 3');
  });

  it('keeps every document of kubectl -o yaml output', () => {
    const text =
      'apiVersion: v1\nkind: Pod\nmetadata:\n  name: a\n---\napiVersion: v1\nkind: Pod\nmetadata:\n  name: b\n';
    const out = maskKubectlOutput(text);
    expect(out).toContain('name: a');
    expect(out).toContain('name: b');
  });
});

describe('kubectl', () => {
  it('runs a looking command and returns masked output', async () => {
    const { access, kubectlRuns } = await open({
      script: sink => {
        sink(out('NAME   READY\napi-1  1/1\n'));
        sink(out('token: abcdef0123456789\n'));
        sink(done({ exitCode: 0 }));
      }
    });
    const result = await access.kubectl(['kubectl', 'get', 'pods', '-n', 'shop']);
    expect(kubectlRuns).toEqual([['get', 'pods', '-n', 'shop']]);
    expect(result).toMatchObject({ exitCode: 0, endedBy: 'completed', truncated: false });
    expect(result.output).toContain('api-1');
    expect(result.output).not.toContain('abcdef0123456789');
  });

  it('applies the kubectl tab’s filter', async () => {
    const { access, kubectlRuns } = await open();
    for (const args of [
      [],
      ['config', 'view'],
      ['get', 'pods', '--kubeconfig=/etc/x'],
      ['get', 'pods', '--token', 'abc'],
      ['exec', 'pod', '--', 'sh'],
      ['frobnicate']
    ]) {
      expect(await code(access.kubectl(args))).toMatchObject({ code: 'invalid' });
    }
    expect(kubectlRuns).toHaveLength(0);
  });

  it('only runs looking verbs on a read-only cluster', async () => {
    const { access, kubectlRuns } = await open({
      cluster: { readOnly: true },
      script: sink => sink(done({ exitCode: 0 }))
    });
    expect(await code(access.kubectl(['delete', 'pod', 'x']))).toMatchObject({ code: 'read-only' });
    expect(await code(access.kubectl(['apply', '-f', 'x.yaml']))).toMatchObject({
      code: 'read-only'
    });
    await access.kubectl(['get', 'pods']);
    expect(kubectlRuns).toEqual([['get', 'pods']]);
  });

  it('keeps Secrets out of kubectl', async () => {
    const { access, kubectlRuns } = await open();
    for (const args of [
      ['get', 'secret', 'db', '-o', 'yaml'],
      ['get', 'secrets', '-n', 'shop'],
      ['get', 'cm,secret'],
      ['get', 'secret/db'],
      ['get', 'secrets.v1']
    ]) {
      expect(await code(access.kubectl(args))).toMatchObject({ code: 'invalid' });
    }
    expect(kubectlRuns).toHaveLength(0);
  });

  it('refuses --raw and any word naming Secrets, in any spelling (review 2026-11-13, H4)', async () => {
    const { access, kubectlRuns } = await open();
    for (const args of [
      ['get', '--raw=/api/v1/namespaces/x/secrets'],
      ['get', '--raw', '/api/v1/namespaces/x/pods'],
      ['get', 'pods,secrets'],
      ['get', 'Secret', 'x'],
      ['get', 'SECRETS', '-A'],
      ['get', 'cm', '-o', 'jsonpath={.items[*].data}', '--field-selector=metadata.name=secretive'],
      ['describe', 'secret', 'db'],
      ['get', 'pods', '--selector=app=secrets']
    ]) {
      expect(await code(access.kubectl(args)), args.join(' ')).toMatchObject({ code: 'invalid' });
    }
    expect(kubectlRuns).toHaveLength(0);
  });

  it('refuses the output formats that print the object and sends the model to kube_get (H5)', async () => {
    const { access, kubectlRuns } = await open();
    for (const args of [
      ['get', 'pods', '-o', 'yaml'],
      ['get', 'pods', '-oyaml'],
      ['get', 'pods', '-o=json'],
      ['get', 'pods', '--output=jsonpath={.items[*].spec}'],
      ['get', 'pods', '--output', 'json'],
      ['get', 'cm', '-o', 'go-template={{.}}'],
      ['get', 'pods', '-o', 'custom-columns=N:.metadata.name'],
      ['get', 'pods', '--template={{.}}'],
      ['get', 'pods', '-Ao', 'yaml']
    ]) {
      const err = await code(access.kubectl(args));
      expect(err, args.join(' ')).toMatchObject({ code: 'invalid' });
      expect(errorMessage(err)).toContain('kube_get');
    }
    expect(kubectlRuns).toHaveLength(0);
  });

  it('still runs -o wide and -o name', async () => {
    const { access, kubectlRuns } = await open({ script: sink => sink(done({ exitCode: 0 })) });
    await access.kubectl(['get', 'pods', '-o', 'wide']);
    await access.kubectl(['get', 'pods', '-o', 'name']);
    expect(kubectlRuns).toHaveLength(2);
  });

  it('masks a Secret that comes back as JSON or YAML, and env values in describe text', async () => {
    const { access } = await open({
      script: sink => {
        sink(out('{"kind":"Secret","metadata":{"name":"db"},"data":{"p":"aHVudGVyMg=="}}'));
        sink(done({ exitCode: 0 }));
      }
    });
    const json = await access.kubectl(['logs', 'api-1']);
    expect(json.output).not.toContain('aHVudGVyMg');
    const { access: second } = await open({
      script: sink => {
        sink(out('    Environment:\n      DB_PASSWORD:  hunter2\n      LOG_LEVEL:  debug\n'));
        sink(done({ exitCode: 0 }));
      }
    });
    const text = await second.kubectl(['describe', 'pod', 'api-1']);
    expect(text.output).not.toContain('hunter2');
    expect(text.output).toContain('debug');
  });

  it('needs the device switch, and on production the cluster’s name', async () => {
    const off = await open({ cluster: { kubectlEnabled: () => false } });
    expect(await code(off.access.kubectl(['get', 'pods']))).toMatchObject({ code: 'needs-user' });

    const prod = await open({
      cluster: { environment: 'production', name: 'prod-eu' },
      script: sink => sink(done({ exitCode: 0 }))
    });
    expect(await code(prod.access.kubectl(['get', 'pods']))).toMatchObject({
      code: 'confirm-required',
      detail: { confirmWith: 'prod-eu' }
    });
    expect(prod.kubectlRuns).toHaveLength(0);
    await prod.access.kubectl(['get', 'pods'], { confirm: 'prod-eu' });
    expect(prod.kubectlRuns).toHaveLength(1);
  });

  it('passes on what stops kubectl starting (not installed, plugin not approved)', async () => {
    const { access } = await open({
      cluster: {
        startKubectl: async () => {
          throw new KubeAccessError('needs-user', 'kubectl is not installed');
        }
      }
    });
    expect(await code(access.kubectl(['get', 'pods']))).toMatchObject({ code: 'needs-user' });
  });

  it('caps the output', async () => {
    const { access } = await open({ script: sink => sink(out('z'.repeat(200_000))) });
    const result = await access.kubectl(['logs', 'api-1']);
    expect(result).toMatchObject({ endedBy: 'cap', truncated: true });
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(64 * 1024);
  });
});

// ── writes ──

const REF = {
  group: 'apps',
  version: 'v1',
  resource: 'deployments',
  kind: 'Deployment',
  namespace: 'shop',
  name: 'api'
};
const scale: KubeWriteAction = { type: 'scale', ref: REF, replicas: 3 };
const apply: KubeWriteAction = {
  type: 'apply',
  ref: REF,
  yaml: 'kind: Deployment\nmetadata:\n  name: api\nspec:\n  replicas: 3\n',
  original: 'kind: Deployment\nmetadata:\n  name: api\nspec:\n  replicas: 2\n',
  dryRun: false
};
const secretRef = {
  group: '',
  version: 'v1',
  resource: 'secrets',
  kind: 'Secret',
  namespace: 'shop',
  name: 'db'
};

describe('writes', () => {
  it('sends a change through the manager’s write, as main', async () => {
    const { access, sessions } = await open();
    const outcome = await access.write(scale);
    expect(sessions.write).toHaveBeenCalledWith('c1', IN_PROCESS_OWNER, scale);
    expect(outcome).toMatchObject({ summary: 'done', dryRun: false });
    expect(outcome.description).toMatchObject({
      op: 'scale',
      targets: ['deployment.apps shop/api'],
      confirm: {}
    });
  });

  it('refuses every change, a preview included, on a read-only cluster', async () => {
    const { access, sessions } = await open({ cluster: { readOnly: true } });
    expect(await code(access.write(scale))).toMatchObject({ code: 'read-only' });
    expect(await code(access.write(apply, { dryRun: true }))).toMatchObject({ code: 'read-only' });
    expect(sessions.write).not.toHaveBeenCalled();
    expect(access.describeWrite(scale).refusal).toMatchObject({ code: 'read-only' });
  });

  it('needs the cluster’s name on production, except for a dry run', async () => {
    const { access, sessions } = await open({
      cluster: { environment: 'production', name: 'prod-eu' },
      handler: () => ({ summary: 'ok' })
    });
    expect(access.describeWrite(scale).confirm).toEqual({ clusterName: 'prod-eu' });
    expect(access.describeWrite(apply, { dryRun: true }).confirm).toEqual({});

    const err = (await code(access.write(scale))) as KubeAccessError;
    expect(err).toMatchObject({ code: 'confirm-required', detail: { confirmWith: 'prod-eu' } });
    expect(await code(access.write(scale, { confirm: 'prod' }))).toMatchObject({
      code: 'confirm-required'
    });
    expect(sessions.write).not.toHaveBeenCalled();

    await access.write(scale, { confirm: 'prod-eu' });
    expect(sessions.write).toHaveBeenCalledTimes(1);

    // A preview needs nothing typed, and is sent as a dry run whatever the action said.
    const preview = await access.write(apply, { dryRun: true });
    expect(preview.dryRun).toBe(true);
    expect(sessions.write).toHaveBeenLastCalledWith('c1', IN_PROCESS_OWNER, {
      ...apply,
      dryRun: true
    });
  });

  it('does not let dryRun:false leave a real apply unconfirmed, and takes the action’s own dryRun otherwise', async () => {
    const { access, sessions } = await open({
      cluster: { environment: 'production', name: 'prod-eu' }
    });
    const asked = { ...apply, dryRun: true };
    expect((await access.write(asked)).dryRun).toBe(true);
    expect(await code(access.write(asked, { dryRun: false }))).toMatchObject({
      code: 'confirm-required'
    });
    expect(sessions.write).toHaveBeenCalledTimes(1);
  });

  it('has no preview for a delete, a scale and the rest', async () => {
    const { access, sessions } = await open();
    expect(await code(access.write({ type: 'delete', ref: REF }, { dryRun: true }))).toMatchObject({
      code: 'invalid'
    });
    expect(() => access.describeWrite(scale, { dryRun: true })).toThrow(/dry run/i);
    expect(sessions.write).not.toHaveBeenCalled();
  });

  it('asks for a Secret’s name on any cluster and never repeats the value', async () => {
    const { access, sessions } = await open();
    const set: KubeWriteAction = {
      type: 'secret-set',
      ref: secretRef,
      key: 'password',
      value: 'hunter2-new'
    };
    const description = access.describeWrite(set);
    expect(description.confirm).toEqual({ typeName: 'db' });
    expect(JSON.stringify(description)).not.toContain('hunter2-new');
    expect(description.summary).toContain('11 bytes');

    expect(await code(access.write(set))).toMatchObject({
      code: 'confirm-required',
      detail: { confirmWith: 'db' }
    });
    expect(await code(access.write(set, { confirmName: 'other' }))).toMatchObject({
      code: 'confirm-required'
    });
    expect(sessions.write).not.toHaveBeenCalled();
    await access.write(set, { confirmName: 'db' });
    expect(sessions.write).toHaveBeenCalledTimes(1);
    expect(
      await code(access.write({ type: 'secret-delete-key', ref: secretRef, key: 'x' }))
    ).toMatchObject({
      code: 'confirm-required'
    });
  });

  it('asks for a release’s name to roll back, but not to preview one', async () => {
    const { access } = await open();
    const rollback: KubeWriteAction = {
      type: 'helm-rollback',
      namespace: 'shop',
      release: 'web',
      revision: 2,
      dryRun: false
    };
    expect(await code(access.write(rollback))).toMatchObject({
      code: 'confirm-required',
      detail: { confirmWith: 'web' }
    });
    expect((await access.write(rollback, { dryRun: true })).dryRun).toBe(true);
    expect((await access.write(rollback, { confirmName: 'web' })).dryRun).toBe(false);
  });

  it('gives an approval card the exact manifest, masked, and the patch', async () => {
    const { access } = await open();
    const secretManifest: KubeWriteAction = {
      type: 'create',
      yaml: 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: db\n  namespace: shop\nstringData:\n  password: hunter2\n---\nkind: ConfigMap\nmetadata:\n  name: app\ndata:\n  a: b\n',
      namespace: 'shop',
      dryRun: true
    };
    const d = access.describeWrite(secretManifest);
    expect(d.targets).toEqual(['secret shop/db', 'configmap shop/app']);
    expect(d.manifest).toContain('kind: Secret');
    expect(d.manifest).not.toContain('hunter2');
    expect(d.manifest).toContain('a: b');

    const patch = access.describeWrite({
      type: 'patch',
      ref: REF,
      patch: { spec: { replicas: 1 }, metadata: { annotations: { token: 'abc' } } }
    });
    expect(JSON.parse(patch.patch!)).toMatchObject({ spec: { replicas: 1 } });
    expect(access.describeWrite(apply).manifest).toContain('replicas: 3');
  });

  it('shows the approval card everything but Secret values (review 2026-11-13, M6)', async () => {
    const { access } = await open();
    const yaml = [
      'apiVersion: v1',
      'kind: Secret',
      'metadata:',
      '  name: db',
      'stringData:',
      '  password: hunter2',
      'data:',
      '  other: c2VjcmV0',
      '---',
      'apiVersion: v1',
      'kind: ConfigMap',
      'metadata:',
      '  name: app',
      'data:',
      '  password: cm-visible-1',
      '---',
      'apiVersion: apps/v1',
      'kind: Deployment',
      'metadata:',
      '  name: web',
      'spec:',
      '  template:',
      '    spec:',
      '      containers:',
      '        - name: web',
      '          env:',
      '            - name: DB_PASSWORD',
      '              value: env-visible-2',
      '          args: ["--token=arg-visible-3"]',
      ''
    ].join('\n');
    const card = access.describeWrite({ type: 'create', yaml, namespace: 'shop', dryRun: true });
    expect(card.manifest).not.toContain('hunter2');
    expect(card.manifest).not.toContain('c2VjcmV0');
    expect(card.manifest).toMatch(/\d+ bytes/);
    // what the user approves must be readable: nothing else is hidden
    expect(card.manifest).toContain('cm-visible-1');
    expect(card.manifest).toContain('env-visible-2');
    expect(card.manifest).toContain('arg-visible-3');
    // a manifest with no Secret is shown byte for byte
    const plain = 'kind: ConfigMap\nmetadata:\n  name: x # keep\ndata:\n  token: shown\n';
    expect(
      access.describeWrite({ type: 'create', yaml: plain, namespace: 'shop', dryRun: false })
        .manifest
    ).toBe(plain);
    // a patch of a Secret hides its values, any other patch is shown as it is
    const secretPatch = access.describeWrite({
      type: 'patch',
      ref: { ...REF, kind: 'Secret', name: 'db' },
      patch: { stringData: { password: 'hunter9' } }
    });
    expect(secretPatch.patch).not.toContain('hunter9');
    const otherPatch = access.describeWrite({
      type: 'patch',
      ref: REF,
      patch: { data: { token: 'visible-9' } }
    });
    expect(otherPatch.patch).toContain('visible-9');
  });

  it('masks the YAML a preview returns', async () => {
    const env = await open();
    env.sessions.write.mockResolvedValueOnce({
      summary: 'would apply',
      yaml: 'kind: Secret\nmetadata:\n  name: db\ndata:\n  p: aHVudGVyMg==\n'
    });
    const outcome = await env.access.write(apply, { dryRun: true });
    expect(outcome.yaml).not.toContain('aHVudGVyMg');
    expect(outcome.yaml).toContain('<redacted>');
  });

  it('refuses a malformed action as the page’s handler would', async () => {
    const { access, sessions } = await open();
    const bad = [
      { type: 'format-disk' },
      { type: 'scale', ref: REF, replicas: 1.5 },
      { type: 'delete', ref: { ...REF, name: '../x' } },
      { type: 'apply', ref: REF, yaml: 'x', original: 'y', dryRun: 'yes' },
      { type: 'drain', ref: REF, waitSeconds: 9999 }
    ] as unknown as KubeWriteAction[];
    for (const action of bad) {
      expect(await code(access.write(action))).toMatchObject({ code: 'invalid' });
    }
    expect(sessions.write).not.toHaveBeenCalled();
  });

  it('maps what the worker says when a change fails', async () => {
    const { access, sessions } = await open();
    sessions.write.mockRejectedValueOnce(new KubeApiError('Not allowed (403)', 403));
    expect(await code(access.write(scale))).toMatchObject({ code: 'forbidden' });
    sessions.write.mockRejectedValueOnce(new KubeApiError('conflict', 409));
    expect(await code(access.write(scale))).toMatchObject({ code: 'cluster-error' });
  });
});

// ── closing ──

describe('close', () => {
  it('gives the cluster back once, and later calls fail', async () => {
    const { access, release } = await open();
    access.close();
    access.close();
    expect(release).toHaveBeenCalledTimes(1);
    expect(await code(access.namespaces())).toMatchObject({ code: 'invalid' });
    expect(await code(access.write(scale))).toMatchObject({ code: 'invalid' });
  });

  it('ends a one-shot that is still running and stops its stream', async () => {
    const { access, stopped } = await open({ script: () => undefined });
    const run = access.exec({
      namespace: 'shop',
      pod: 'api-1',
      container: 'api',
      command: ['sleep', '60']
    });
    await vi.waitFor(() => expect((access as unknown as { closed: boolean }).closed).toBe(false));
    await new Promise(r => setTimeout(r, 10));
    access.close();
    expect(await run).toMatchObject({ endedBy: 'aborted' });
    expect(stopped).toEqual(['stream-1']);
  });

  it('ends a running kubectl too', async () => {
    const stop = vi.fn();
    const { access } = await open({
      cluster: { startKubectl: async () => ({ stop }) }
    });
    const run = access.kubectl(['get', 'pods', '-w']);
    await new Promise(r => setTimeout(r, 10));
    access.close();
    expect(await run).toMatchObject({ endedBy: 'aborted' });
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
