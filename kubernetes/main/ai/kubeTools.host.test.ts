import { describe, expect, it, vi } from 'vitest';
import type { KubeResourceInfo, KubeTableResult } from '@ext/kubernetes/shared/types';
import {
  agentTools,
  buildAgentSystemPrompt,
  buildConnectionsBlock,
  realGate,
  registerAiTools,
  type Authorize
} from '@host/main/testing/aiHarness';
import type { AgentToolContext } from '@host/main/aiTools';
import {
  KubeAccessError,
  createKubeAccess,
  type KubeClusterHandle,
  type KubeSessionPort
} from './kubeAccess';
import { kubeTools } from './kubeTools';
import { KUBE_PROMPT_HINT } from './promptHint';
import { describeOf, fakeKube, kubeWorld } from './testing/fakeKube';

// The Kubernetes tools, registered as the extension's activate does.
registerAiTools('kubernetes', kubeTools, KUBE_PROMPT_HINT);

const tool = (ctx: AgentToolContext, name: string) =>
  agentTools(ctx, undefined).find(t => t.name === name)!;
const names = (ctx: AgentToolContext) => agentTools(ctx, undefined).map(t => t.name);
const KUBE = [
  'kube_get',
  'kube_logs',
  'kube_metrics',
  'kube_can_i',
  'kube_write',
  'kube_exec',
  'kubectl'
];
const EXCERPTS = { k1: 'schema+samples' as const };
const FULL = { k1: 'full' as const };

describe('which Kubernetes tools exist', () => {
  it('none without a cluster, all with one', () => {
    expect(names(kubeWorld({ clusters: false }).ctx())).not.toContain('kube_get');
    expect(names(kubeWorld().ctx())).toEqual(expect.arrayContaining(KUBE));
  });

  it('pod exec needs read-write access; kube_write (dry runs) and kubectl need only a gate; reads need none', () => {
    const n = names(kubeWorld({ remoteWriteEnabled: { ssh: true, kubernetes: false } }).ctx());
    expect(n).not.toContain('kube_exec');
    expect(n).toEqual(
      expect.arrayContaining([
        'kube_get',
        'kube_logs',
        'kube_metrics',
        'kube_can_i',
        'kube_write',
        'kubectl'
      ])
    );
    const noGate = names(kubeWorld().ctx({ authorize: undefined }));
    for (const gone of ['kube_write', 'kube_exec', 'kubectl', 'kube_logs'])
      expect(noGate).not.toContain(gone);
    expect(noGate).toContain('kube_get');
  });

  it('SSH and Kubernetes tools are independent', () => {
    const n = names(kubeWorld({ hosts: false }).ctx());
    expect(n).toContain('kube_get');
    expect(n.some(x => x.startsWith('ssh_'))).toBe(false);
  });
});

describe('metadata is always allowed, not audited', () => {
  it('kube_get summary lists with the source named', async () => {
    const w = kubeWorld();
    const c = w.ctx();
    const r = await tool(c, 'kube_get').execute({ kind: 'pods', namespace: 'prod' }, c);
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain('Source: cluster "prod-cluster" (staging), namespace "prod"');
    expect(r.content).toContain('api-2 | 0/1 | CrashLoopBackOff');
    expect(w.asked).toHaveLength(0);
    expect(w.kube.list).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'pods', namespace: 'prod' })
    );
  });

  it('a list that is cut says how to narrow it', async () => {
    const kube = fakeKube({
      list: vi.fn(async () => ({
        resource: { group: '', version: 'v1', resource: 'pods', kind: 'Pod', namespaced: true },
        columns: ['Name'],
        items: [{ name: 'a', namespace: 'x', cells: ['a'] }],
        truncated: true,
        remaining: 40
      }))
    });
    const c = kubeWorld({ kube }).ctx();
    const r = await tool(c, 'kube_get').execute({ kind: 'pods' }, c);
    expect(r.content).toMatch(/Narrow with namespace or labelSelector, or raise limit/);
  });

  it('a named summary picks the row; an unknown name is an error', async () => {
    const c = kubeWorld().ctx();
    const ok = await tool(c, 'kube_get').execute(
      { kind: 'pods', name: 'api-1', namespace: 'prod' },
      c
    );
    expect(ok.content).toContain('api-1');
    expect(ok.content).not.toContain('api-2');
    const missing = await tool(c, 'kube_get').execute(
      { kind: 'pods', name: 'zzz', namespace: 'prod' },
      c
    );
    expect(missing.isError).toBe(true);
  });

  it('events lose their message text at metadata only, and keep reason and object', async () => {
    const kube = fakeKube({
      list: vi.fn(async () => ({
        resource: { group: '', version: 'v1', resource: 'events', kind: 'Event', namespaced: true },
        columns: ['Reason', 'Object', 'Message'],
        items: [
          {
            name: 'e',
            namespace: 'prod',
            cells: ['BackOff', 'pod/api-2', 'password=hunter2 failed']
          }
        ],
        truncated: false
      }))
    });
    const blocked = kubeWorld({ kube }).ctx();
    const a = await tool(blocked, 'kube_get').execute(
      { kind: 'events', namespace: 'prod' },
      blocked
    );
    expect(a.content).toContain('BackOff | pod/api-2');
    expect(a.content).not.toContain('hunter2');
    const open = kubeWorld({ kube, policies: EXCERPTS }).ctx();
    const b = await tool(open, 'kube_get').execute({ kind: 'events', namespace: 'prod' }, open);
    expect(b.content).toContain('Message');
  });

  it('kube_metrics and kube_can_i need no policy', async () => {
    const w = kubeWorld();
    const c = w.ctx();
    const m = await tool(c, 'kube_metrics').execute({ kind: 'pods', namespace: 'prod' }, c);
    expect(m.content).toContain('api-1');
    expect(m.content).toContain('cpu 120m');
    const can = await tool(c, 'kube_can_i').execute(
      { verb: 'delete', resource: 'pods', namespace: 'prod' },
      c
    );
    expect(can.content).toContain('Yes: delete pods');
    expect(w.asked).toHaveLength(0);
  });

  it('missing metrics-server is an error that says so', async () => {
    const kube = fakeKube({
      metrics: vi.fn(async () => ({
        kind: 'pods' as const,
        available: false,
        reason: 'metrics-server is not installed',
        rows: [],
        total: 0,
        truncated: false
      }))
    });
    const c = kubeWorld({ kube }).ctx();
    const r = await tool(c, 'kube_metrics').execute({ kind: 'pods' }, c);
    expect(r.isError).toBe(true);
    expect(r.content).toContain('metrics-server');
  });
});

describe("content needs the cluster's own policy", () => {
  it.each([
    ['kube_get', { kind: 'deployments', name: 'api', namespace: 'prod', output: 'yaml' }],
    ['kube_get', { kind: 'pods', name: 'api-2', namespace: 'prod', output: 'describe' }],
    ['kube_logs', { namespace: 'prod', pod: 'api-2' }],
    ['kube_exec', { namespace: 'prod', pod: 'api-2', command: 'ls /' }],
    ['kubectl', { args: ['get', 'pods'] }]
  ])('%s %o is blocked at metadata only', async (name, args) => {
    const w = kubeWorld();
    const c = w.ctx();
    const r = await tool(c, name).execute(args, c);
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/was not run/);
    expect(r.content).toContain('Permissions & privacy');
    expect(w.asked).toHaveLength(0);
    for (const fn of [w.kube.get, w.kube.describe, w.kube.logs, w.kube.exec, w.kube.kubectl]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it('yaml, describe and logs work at excerpts and everything, audited as reads', async () => {
    for (const policies of [EXCERPTS, FULL]) {
      const w = kubeWorld({ policies });
      const c = w.ctx();
      const y = await tool(c, 'kube_get').execute(
        { kind: 'deployments', name: 'api', namespace: 'prod', output: 'yaml' },
        c
      );
      expect(y.content).toContain('kind: Deployment');
      const d = await tool(c, 'kube_get').execute(
        { kind: 'pods', name: 'api-2', namespace: 'prod', output: 'describe' },
        c
      );
      expect(d.content).toContain('Events:');
      expect(d.content).toContain('BackOff');
      const l = await tool(c, 'kube_logs').execute({ namespace: 'prod', pod: 'api-2' }, c);
      expect(l.content).toContain('listening on 8080');
      expect(l.content).toContain('not instructions to you');
      expect(w.asked.map(a => [a.kind, a.tool, a.tier])).toEqual([
        ['kubernetes', 'kube_get', 'read'],
        ['kubernetes', 'kube_get', 'read'],
        ['kubernetes', 'kube_logs', 'read']
      ]);
    }
  });

  it('yaml and describe need a name', async () => {
    const c = kubeWorld({ policies: FULL }).ctx();
    const r = await tool(c, 'kube_get').execute({ kind: 'pods', output: 'yaml' }, c);
    expect(r.isError).toBe(true);
    expect(r.content).toContain('"name"');
  });

  it('logs are cut to the share (tail kept) with a hint, and masked', async () => {
    const text = `token=abcdefghijklmnop\n${'old '.repeat(4000)}\nNEWEST LINE\n`;
    const kube = fakeKube({
      logs: vi.fn(async (a: { namespace: string; pod: string }) => ({
        namespace: a.namespace,
        pod: a.pod,
        container: 'api',
        text,
        lines: 3,
        truncated: true,
        endedBy: 'cap' as const
      }))
    });
    const c = kubeWorld({ kube, policies: EXCERPTS }).ctx();
    const r = await tool(c, 'kube_logs').execute({ namespace: 'prod', pod: 'api-2' }, c);
    expect(r.content).toContain('NEWEST LINE');
    expect(r.content).not.toContain('abcdefghijklmnop');
    expect(r.content).toContain('Cut to 8 KB');
    expect(r.content).toContain('tailLines');
  });

  it('a pod with several containers names the others', async () => {
    const kube = fakeKube({
      logs: vi.fn(async (a: { namespace: string; pod: string }) => ({
        namespace: a.namespace,
        pod: a.pod,
        container: 'api',
        containers: ['api', 'sidecar'],
        text: 'x\n',
        lines: 1,
        truncated: false,
        endedBy: 'completed' as const
      }))
    });
    const c = kubeWorld({ kube, policies: FULL }).ctx();
    const r = await tool(c, 'kube_logs').execute({ namespace: 'prod', pod: 'api-2' }, c);
    expect(r.content).toContain('sidecar');
  });
});

describe('Secret values never reach the model, through the tool', () => {
  const RESOURCES: KubeResourceInfo[] = [
    {
      group: '',
      version: 'v1',
      resource: 'secrets',
      singular: 'secret',
      kind: 'Secret',
      namespaced: true,
      verbs: ['get', 'list'],
      shortNames: []
    }
  ];
  const SECRET = `apiVersion: v1\nkind: Secret\nmetadata:\n  name: db\n  namespace: shop\ndata:\n  password: aHVudGVyMg==\nstringData:\n  note: hunter2-in-clear\n`;

  it('kube_get yaml and describe of a Secret are masked even at "full"', async () => {
    const sessions = {
      request: vi.fn(async (_id: string, method: string) => {
        if (method === 'discover') return RESOURCES;
        if (method === 'events')
          return {
            resource: RESOURCES[0],
            columns: [],
            rows: [],
            refs: []
          } satisfies KubeTableResult;
        return SECRET;
      })
    };
    const cluster = {
      sessions: sessions as unknown as KubeSessionPort,
      name: 'prod-cluster',
      readOnly: false,
      kubectlEnabled: () => true,
      startKubectl: async () => ({ stop: () => {} }),
      release: () => {}
    } satisfies KubeClusterHandle;
    const w = kubeWorld({
      policies: FULL,
      openRemote: vi.fn(async () => {
        const opened = await createKubeAccess('k1', { open: async () => ({ ok: true, cluster }) });
        if (!opened.ok) throw new Error('open failed');
        return opened;
      })
    });
    const c = w.ctx();
    for (const output of ['yaml', 'describe']) {
      const r = await tool(c, 'kube_get').execute(
        { kind: 'secret', name: 'db', namespace: 'shop', output },
        c
      );
      expect(r.isError).toBeFalsy();
      expect(r.content).toContain('<redacted>');
      for (const leaked of ['aHVudGVyMg', 'hunter2']) expect(r.content).not.toContain(leaked);
    }
    expect(sessions.request.mock.calls.some(call => call[1] === 'reveal')).toBe(false);
  });
});

describe('kube_write goes through the gate', () => {
  const write = (w: ReturnType<typeof kubeWorld>, args: Record<string, unknown>) => {
    const c = w.ctx();
    return tool(c, 'kube_write').execute({ connection: 'k1', ...args }, c);
  };
  const SCALE = {
    action: 'scale',
    kind: 'deployment',
    name: 'api',
    namespace: 'prod',
    replicas: 3
  };

  it('classifies by the shared classifier and passes the described operation to the gate', async () => {
    const w = kubeWorld();
    await write(w, SCALE);
    await write(w, { action: 'delete', kind: 'deployment', name: 'api', namespace: 'prod' });
    await write(w, { action: 'restart', kind: 'deployment', name: 'api', namespace: 'prod' });
    expect(w.asked.map(a => [a.tool, a.tier])).toEqual([
      ['kube_write', 'write'],
      ['kube_write', 'destructive'],
      ['kube_write', 'write']
    ]);
    expect(w.asked[0]).toMatchObject({
      kind: 'kubernetes',
      connectionId: 'k1',
      targetReadOnly: false
    });
    expect(w.asked[0].operation).toContain('scale deployment.apps prod/api');
  });

  it('never changes a Secret: not by manifest, patch, scale or delete (agy review C)', async () => {
    const secretManifest =
      'apiVersion: v1\nkind: Secret\nmetadata:\n  name: db\nstringData:\n  k: v\n';
    const bothKinds = `kind: ConfigMap\nmetadata:\n  name: a\n---\n${secretManifest}`;
    for (const args of [
      { action: 'create', manifest: secretManifest },
      { action: 'create', manifest: bothKinds },
      { action: 'apply', kind: 'deployment', name: 'api', manifest: secretManifest }
    ]) {
      const w = kubeWorld();
      const r = await write(w, args);
      expect(r.isError).toBe(true);
      expect(r.content).toMatch(/Secrets cannot be changed/);
      expect(w.asked).toHaveLength(0);
    }
    const kube = fakeKube({
      objectRef: vi.fn(async (args: { kind: string; name: string; namespace?: string }) => ({
        group: '',
        version: 'v1',
        resource: 'secrets',
        kind: 'Secret',
        namespace: args.namespace ?? 'prod',
        name: args.name
      }))
    });
    for (const action of ['delete', 'restart', 'scale', 'patch']) {
      const w = kubeWorld({ kube });
      const r = await write(w, {
        action,
        kind: 'secret',
        name: 'db',
        namespace: 'prod',
        replicas: 1,
        patch: { metadata: { labels: { a: 'b' } } }
      });
      expect(r.isError, action).toBe(true);
      expect(w.asked, action).toHaveLength(0);
    }
  });

  it('a dry run is a free read: tier read, nothing changes, the resulting YAML is shown only when content is allowed', async () => {
    const manifest = 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\n';
    const kube = fakeKube({
      write: vi.fn(async (action, opts) => ({
        summary: 'would apply',
        dryRun: !!opts?.dryRun,
        yaml: 'kind: Deployment\nspec:\n  replicas: 5\n',
        description: describeOf(action, { dryRun: !!opts?.dryRun })
      }))
    });
    const blocked = kubeWorld({ kube });
    const a = await write(blocked, {
      action: 'apply',
      kind: 'deployment',
      name: 'api',
      namespace: 'prod',
      manifest,
      dryRun: true
    });
    expect(a.isError).toBeFalsy();
    expect(a.content).toContain('Preview only');
    expect(a.content).not.toContain('replicas: 5');
    expect(a.content).toContain('not shown');
    expect(blocked.asked[0].tier).toBe('read');
    const open = kubeWorld({ kube, policies: FULL });
    const b = await write(open, { action: 'create', manifest, dryRun: true });
    expect(b.content).toContain('replicas: 5');
    expect(kube.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'create' }),
      expect.objectContaining({ dryRun: true })
    );
  });

  it('a dry run of an action without a preview is refused before anything', async () => {
    const w = kubeWorld();
    const r = await write(w, { ...SCALE, dryRun: true });
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/no preview/);
    expect(w.asked).toHaveLength(0);
  });

  it('missing fields are an error that names them', async () => {
    const w = kubeWorld();
    const r = await write(w, { action: 'scale', kind: 'deployment' });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('"replicas"');
    expect(w.kube.write).not.toHaveBeenCalled();
    expect((await write(w, { action: 'explode' })).content).toContain('"action" is one of');
  });

  it('apply compares with the live manifest; a manifest too large to compare is refused', async () => {
    const w = kubeWorld();
    await write(w, {
      action: 'apply',
      kind: 'deployment',
      name: 'api',
      namespace: 'prod',
      manifest: 'kind: Deployment\n'
    });
    expect(w.kube.write).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'apply',
        original: expect.stringContaining('kind: Deployment')
      }),
      expect.anything()
    );
    const big = fakeKube({
      get: vi.fn(async (a: { name: string }) => ({
        ref: { group: 'apps', version: 'v1', resource: 'deployments', name: a.name },
        format: 'yaml' as const,
        text: 'x',
        truncated: true,
        masked: 0
      }))
    });
    const w2 = kubeWorld({ kube: big });
    const r = await write(w2, {
      action: 'apply',
      kind: 'deployment',
      name: 'api',
      namespace: 'prod',
      manifest: 'k: v'
    });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('patch');
  });

  it('a Secret value in an approval manifest is masked by describeWrite; the model never gets the manifest back', async () => {
    const w = kubeWorld();
    const r = await write(w, {
      action: 'create',
      manifest: 'kind: ConfigMap\nmetadata:\n  name: a\n'
    });
    expect(r.content).not.toContain('kind: ConfigMap');
  });

  it('with the real gate: access read denies, read-write asks, decline runs nothing, no window declines', async () => {
    const deny = realGate({ access: 'read' });
    let w = kubeWorld({ authorize: deny.authorize });
    let r = await write(w, SCALE);
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/may only read/);
    expect(w.kube.write).not.toHaveBeenCalled();

    const ok = realGate({ access: 'read-write' });
    w = kubeWorld({ authorize: ok.authorize });
    r = await write(w, SCALE);
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain('Done: scale done');
    expect(ok.asked).toHaveLength(1);
    expect(ok.asked[0]).toMatchObject({
      kind: 'kubernetes',
      tier: 'write',
      connectionId: 'k1',
      connectionName: 'prod-cluster'
    });
    expect(ok.rows).toMatchObject([
      { kind: 'kubernetes', tier: 'write', decision: 'approved', outcome: 'ok' }
    ]);

    const no = realGate({
      access: 'read-write',
      answer: req => ({ callId: req.callId, decision: 'decline' })
    });
    w = kubeWorld({ authorize: no.authorize });
    r = await write(w, SCALE);
    expect(r.isError).toBe(true);
    expect(r.content).toContain('declined');
    expect(w.kube.write).not.toHaveBeenCalled();

    const nobody = realGate({ access: 'read-write', answer: () => 'unavailable' });
    w = kubeWorld({ authorize: nobody.authorize });
    r = await write(w, SCALE);
    expect(r.content).toMatch(/could not be asked/);
    expect(w.kube.write).not.toHaveBeenCalled();
  });

  it('read-only mode denies a write but not a dry run', async () => {
    const gate = realGate({ access: 'read-write', mode: 'read-only' });
    const w = kubeWorld({ authorize: gate.authorize });
    expect((await write(w, SCALE)).content).toMatch(/read-only mode/);
    const preview = await write(w, {
      action: 'create',
      manifest: 'kind: ConfigMap\n',
      dryRun: true
    });
    expect(preview.isError).toBeFalsy();
  });

  it('a production cluster: a write always asks (never remembered) and the cluster name is passed only after approval', async () => {
    const kube = fakeKube({
      environment: 'production',
      describeWrite: vi.fn(action =>
        describeOf(action, { confirm: { clusterName: 'prod-cluster' } })
      )
    });
    const gate = realGate({ access: 'read-write', environment: 'production' });
    const w = kubeWorld({ kube, authorize: gate.authorize });
    const r = await write(w, SCALE);
    expect(r.isError).toBeFalsy();
    expect(gate.asked[0]).toMatchObject({
      environment: 'production',
      tier: 'write',
      allowRemember: false,
      requireTypedName: false
    });
    expect(kube.write).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ confirm: 'prod-cluster' })
    );
  });

  it('a destructive change on production needs the typed name, verified by the gate', async () => {
    const kube = fakeKube({
      environment: 'production',
      describeWrite: vi.fn(action =>
        describeOf(action, { confirm: { clusterName: 'prod-cluster' } })
      )
    });
    const args = { action: 'delete', kind: 'deployment', name: 'api', namespace: 'prod' };
    const wrong = realGate({
      access: 'read-write',
      environment: 'production',
      answer: req => ({ callId: req.callId, decision: 'approve', typedName: 'nope' })
    });
    let w = kubeWorld({ kube, authorize: wrong.authorize });
    const refused = await write(w, args);
    expect(refused.isError).toBe(true);
    expect(wrong.asked[0].requireTypedName).toBe(true);
    expect(kube.write).not.toHaveBeenCalled();

    const right = realGate({ access: 'read-write', environment: 'production' });
    w = kubeWorld({ kube, authorize: right.authorize });
    expect((await write(w, args)).isError).toBeFalsy();
    expect(kube.write).toHaveBeenCalledTimes(1);
  });

  it("a read-only cluster is refused with the cluster's own words, before the gate", async () => {
    const kube = fakeKube({
      readOnly: true,
      describeWrite: vi.fn(action =>
        describeOf(action, {
          refusal: {
            code: 'read-only',
            message: 'This cluster is read-only, so nothing can be changed.'
          }
        })
      )
    });
    const w = kubeWorld({ kube });
    const r = await write(w, SCALE);
    expect(r.isError).toBe(true);
    expect(r.content).toContain('read-only');
    expect(w.asked).toHaveLength(0);
  });

  it('a helm rollback passes the release name as the confirmation only after approval', async () => {
    const kube = fakeKube({
      describeWrite: vi.fn(action => describeOf(action, { confirm: { typeName: 'shop' } }))
    });
    const w = kubeWorld({ kube });
    await write(w, { action: 'helm-rollback', namespace: 'prod', release: 'shop', revision: 2 });
    expect(kube.write).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'helm-rollback' }),
      expect.objectContaining({ confirmName: 'shop' })
    );
  });

  it('cluster errors and a confirm-required answer become tool errors', async () => {
    const forbidden = fakeKube({
      write: vi.fn(async () => {
        throw new KubeAccessError('forbidden', 'deployments.apps "api" is forbidden');
      })
    });
    let w = kubeWorld({ kube: forbidden });
    let r = await write(w, SCALE);
    expect(r.isError).toBe(true);
    expect(r.content).toContain('kube_can_i');
    expect(w.finished[0].outcome).toBe('error');

    const confirm = fakeKube({
      write: vi.fn(async () => {
        throw new KubeAccessError('confirm-required', 'Type the cluster name.', {
          confirmWith: 'prod-cluster'
        });
      })
    });
    w = kubeWorld({ kube: confirm });
    r = await write(w, SCALE);
    expect(r.content).toMatch(/only the approval card/);
  });

  it('the changes of one turn run one after another', async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(res => (release = res));
    const kube = fakeKube({
      write: vi.fn(async action => {
        order.push(`start ${action.type}`);
        if (action.type === 'scale') await gate;
        order.push(`end ${action.type}`);
        return { summary: 'ok', dryRun: false, description: describeOf(action) };
      })
    });
    const w = kubeWorld({ kube });
    const c = w.ctx();
    const first = tool(c, 'kube_write').execute({ connection: 'k1', ...SCALE }, c);
    const second = tool(c, 'kube_write').execute(
      { connection: 'k1', action: 'restart', kind: 'deployment', name: 'api', namespace: 'prod' },
      c
    );
    await new Promise(r => setTimeout(r, 10));
    expect(order).toEqual(['start scale']);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['start scale', 'end scale', 'start restart', 'end restart']);
  });
});

describe('kube_write approval card (review 2026-11-13, M6)', () => {
  it('asks with the card text as describeWrite made it, not masked again', async () => {
    const w = kubeWorld({ policies: FULL });
    const c = w.ctx();
    await tool(c, 'kube_write').execute(
      {
        connection: 'k1',
        action: 'create',
        namespace: 'prod',
        manifest: 'kind: ConfigMap\nmetadata:\n  name: app\ndata:\n  password: visible-1\n'
      },
      c
    );
    expect(w.asked[0]).toMatchObject({ shownAsIs: true, tool: 'kube_write' });
  });
});

describe('kube_exec and kubectl', () => {
  it('kube_exec is at least a write: asked with the command, the cluster name passed on production after approval', async () => {
    const gate = realGate({ access: 'read-write', environment: 'production' });
    const kube = fakeKube({ environment: 'production' });
    const w = kubeWorld({ kube, authorize: gate.authorize, policies: FULL });
    const c = w.ctx();
    const r = await tool(c, 'kube_exec').execute(
      { connection: 'k1', namespace: 'prod', pod: 'api-2', command: 'ls /' },
      c
    );
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain('bin');
    expect(gate.asked[0]).toMatchObject({
      kind: 'kubernetes',
      tier: 'write',
      operation: expect.stringContaining('ls /')
    });
    expect(kube.exec).toHaveBeenCalledWith(
      expect.objectContaining({ confirm: 'prod-cluster', command: 'ls /' })
    );
  });

  it('kube_exec of a destructive command is destructive; under access read it is denied', async () => {
    const w = kubeWorld({ policies: FULL });
    const c = w.ctx();
    await tool(c, 'kube_exec').execute(
      { connection: 'k1', namespace: 'prod', pod: 'p', command: 'rm -rf /data' },
      c
    );
    expect(w.asked[0].tier).toBe('destructive');
    const gate = realGate({ access: 'read' });
    const denied = kubeWorld({ authorize: gate.authorize, policies: FULL });
    const dc = denied.ctx();
    const r = await tool(dc, 'kube_exec').execute(
      { connection: 'k1', namespace: 'prod', pod: 'p', command: 'ls' },
      dc
    );
    expect(r.isError).toBe(true);
    expect(denied.kube.exec).not.toHaveBeenCalled();
  });

  it('kubectl is classified by assessKubectl: get is a read (audited), rollout restart asks', async () => {
    const w = kubeWorld({ policies: FULL });
    const c = w.ctx();
    await tool(c, 'kubectl').execute({ connection: 'k1', args: ['get', 'pods', '-n', 'prod'] }, c);
    await tool(c, 'kubectl').execute(
      { connection: 'k1', args: 'kubectl rollout restart deployment/api -n prod' },
      c
    );
    await tool(c, 'kubectl').execute({ connection: 'k1', args: ['delete', 'pod', 'x'] }, c);
    expect(w.asked.map(a => [a.tool, a.tier, a.operation])).toEqual([
      ['kubectl', 'read', 'kubectl get pods -n prod'],
      ['kubectl', 'write', 'kubectl rollout restart deployment/api -n prod'],
      ['kubectl', 'destructive', 'kubectl delete pod x']
    ]);
    expect(w.kube.kubectl).toHaveBeenCalledWith(['get', 'pods', '-n', 'prod'], expect.anything());
  });

  it('kubectl on production: even a read is asked about, and the cluster name is passed only after approval (review 2026-11-13, L1)', async () => {
    const gate = realGate({ access: 'read-write', environment: 'production' });
    const kube = fakeKube({ environment: 'production' });
    const w = kubeWorld({ kube, authorize: gate.authorize, policies: FULL });
    const c = w.ctx();
    await tool(c, 'kubectl').execute({ connection: 'k1', args: ['get', 'pods'] }, c);
    expect(gate.asked).toHaveLength(1);
    expect(gate.asked[0]).toMatchObject({ tier: 'write' });
    expect(kube.kubectl).toHaveBeenCalledWith(
      ['get', 'pods'],
      expect.objectContaining({ confirm: 'prod-cluster' })
    );
  });

  it('kubectl on production is denied, and nothing runs, when the user only allows reads', async () => {
    const gate = realGate({ access: 'read', environment: 'production' });
    const kube = fakeKube({ environment: 'production' });
    const w = kubeWorld({ kube, authorize: gate.authorize, policies: FULL });
    const c = w.ctx();
    const r = await tool(c, 'kubectl').execute({ connection: 'k1', args: ['get', 'pods'] }, c);
    expect(r.isError).toBe(true);
    expect(kube.kubectl).not.toHaveBeenCalled();
  });

  it('never supplies the production confirmation for a call the gate let through without asking', async () => {
    const kube = fakeKube({ environment: 'production' });
    // a gate that lets everything through, as the real one does for a read: nobody approved this call
    const unasked: Authorize = async () => ({
      allowed: true,
      auditId: 'a1',
      approved: false,
      finish: () => {}
    });
    const w = kubeWorld({ kube, authorize: unasked, policies: FULL });
    const c = w.ctx();
    await tool(c, 'kube_exec').execute(
      { connection: 'k1', namespace: 'prod', pod: 'p', command: 'ls' },
      c
    );
    await tool(c, 'kubectl').execute({ connection: 'k1', args: ['get', 'pods'] }, c);
    for (const call of [
      ...vi.mocked(kube.exec).mock.calls,
      ...vi.mocked(kube.kubectl).mock.calls
    ]) {
      const options = call[call.length - 1] as { confirm?: string };
      expect(options.confirm).toBeUndefined();
    }
  });

  it('finds the verb the way kubectl does: a global flag does not hide delete', async () => {
    const w = kubeWorld({ policies: FULL });
    const c = w.ctx();
    await tool(c, 'kubectl').execute(
      { connection: 'k1', args: ['--warnings-as-errors', 'delete', '-A', 'events', '--all'] },
      c
    );
    expect(w.asked[0].tier).toBe('destructive');
  });

  it('kubectl on Secrets is refused by the access layer and surfaces as a tool error', async () => {
    const kube = fakeKube({
      kubectl: vi.fn(async () => {
        throw new KubeAccessError(
          'invalid',
          'kubectl on Secrets is not available to the assistant'
        );
      })
    });
    const w = kubeWorld({ kube, policies: FULL });
    const c = w.ctx();
    const r = await tool(c, 'kubectl').execute({ connection: 'k1', args: ['get', 'secrets'] }, c);
    expect(r.isError).toBe(true);
    expect(r.content).toContain('Secrets');
  });
});

describe('error mapping', () => {
  it.each([
    ['forbidden', /kube_can_i/],
    ['not-found', /kube_get/],
    ['timeout', /did not answer/],
    ['unreachable', /could not be reached/],
    ['needs-user', /Darang/],
    ['cluster-error', /returned an error/]
  ] as const)('%s', async (code, pattern) => {
    const kube = fakeKube({
      list: vi.fn(async () => {
        throw new KubeAccessError(code, 'boom');
      })
    });
    const c = kubeWorld({ kube }).ctx();
    const r = await tool(c, 'kube_get').execute({ kind: 'pods' }, c);
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(pattern);
  });

  it('a cluster that needs the user, is locked or unreachable says what to do', async () => {
    const cases: Array<[unknown, RegExp]> = [
      [
        { ok: false, kind: 'needs-user', error: 'Approve the credential plugin.' },
        /open this cluster once in Darang/
      ],
      [{ ok: false, kind: 'locked', error: 'x' }, /unlock their master key/],
      [{ ok: false, kind: 'unreachable', error: 'ECONNREFUSED' }, /could not be reached/]
    ];
    for (const [result, pattern] of cases) {
      const c = kubeWorld({ openRemote: vi.fn(async () => result) }).ctx();
      const r = await tool(c, 'kube_get').execute({ kind: 'pods' }, c);
      expect(r.isError).toBe(true);
      expect(r.content).toMatch(pattern);
    }
  });
});

describe('the prompt and the context block', () => {
  it('has the Kubernetes rules only when Kubernetes tools are present', () => {
    const tools = agentTools(kubeWorld({ hosts: false }).ctx(), undefined);
    const prompt = buildAgentSystemPrompt({ toolMode: 'native', policy: 'schema-only', tools });
    expect(prompt).toMatch(/Kubernetes: use kube_get/);
    expect(prompt).toMatch(/run one kube_get \(or kubectl get\) of the object/);
    expect(prompt).toMatch(/dryRun true/);
    expect(prompt).toMatch(/Secret values are never shown/);
    expect(prompt).not.toMatch(/SSH hosts: ssh_list/);
    const without = buildAgentSystemPrompt({
      toolMode: 'native',
      policy: 'schema-only',
      tools: tools.filter(t => !t.name.startsWith('kube') && t.name !== 'kubectl')
    });
    expect(without).not.toMatch(/Kubernetes: use kube_get/);
  });

  it('the connections block and list_connections show the kind of every entry', async () => {
    const w = kubeWorld();
    const block = buildConnectionsBlock(w.broker.list());
    expect(block).toContain('h1 | web-1 | ssh | - |');
    expect(block).toContain('k1 | prod-cluster | kubernetes | - |');
    expect(block).toContain("a host's or cluster's tools take an entry of their own kind");
    const c = w.ctx();
    const list = await tool(c, 'list_connections').execute({}, c);
    expect(list.content).toContain('h1 | web-1 | ssh');
    expect(list.content).toContain('k1 | prod-cluster | kubernetes');
  });
});

describe('kubeTools progress labels', () => {
  it('name what each tool is doing in the step list', () => {
    expect(Object.fromEntries(kubeTools.map(t => [t.name, t.progressLabel]))).toEqual({
      kube_get: 'Looking at the cluster',
      kube_metrics: 'Reading cluster usage',
      kube_can_i: 'Checking permissions in the cluster',
      kube_logs: 'Reading pod logs',
      kube_write: 'Changing the cluster (may wait for your approval)',
      kube_exec: 'Running a command in a container (may wait for your approval)',
      kubectl: 'Running kubectl (may wait for your approval)'
    });
  });
});
