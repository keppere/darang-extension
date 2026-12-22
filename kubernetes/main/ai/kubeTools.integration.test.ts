import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { AIApprovalRequest } from '@shared/types/ai.types';
import {
  agentTools,
  createAuthorizer,
  createConnectionBroker,
  registerAiTools,
  toolContext,
  type AuditEntry
} from '@host/main/testing/aiHarness';
import type { AgentToolContext } from '@host/main/aiTools';
import { KubeSessionManager, type KubeWorkerChannel } from '../KubeSessionManager';
import { createKubeWorkerHost } from '../workerHost';
import { createKubeAccess } from './kubeAccess';
import { kubeTools } from './kubeTools';

registerAiTools('kubernetes', kubeTools);

/**
 * The Kubernetes tools on a real API server (k3s), through the real broker, the real `kubeAccess` and the real gate
 * (`createAuthorizer` over in-memory settings): summary, a Secret that never leaves with its values, logs, a server-side
 * dry run, and a real change that asks first.
 *
 *   KUBE_TEST_KUBECONFIG=/tmp/claude-1000/kc-ai5a.yaml npx vitest run extensions/kubernetes/main/ai/kubeTools.integration.test.ts
 *
 * The cluster needs the fixtures of `kubeAccess.integration.test.ts` (namespace darang-uat: pod ticker, deployment web,
 * Secret creds). Skipped without `KUBE_TEST_KUBECONFIG`; not run in CI (no cluster there).
 */
const kubeconfigPath = process.env.KUBE_TEST_KUBECONFIG;
const ns = 'darang-uat';

function inProcessChannel(): KubeWorkerChannel {
  let onMessage: Parameters<KubeWorkerChannel['onMessage']>[0] | undefined;
  const host = createKubeWorkerHost(message => queueMicrotask(() => onMessage?.(message)));
  return {
    post: request => void host.handle(request),
    onMessage: listener => (onMessage = listener),
    onExit: () => undefined,
    kill: () => host.close()
  };
}

describe.skipIf(!kubeconfigPath)('the Kubernetes tools on a real cluster', () => {
  let manager: KubeSessionManager;
  let ctx: AgentToolContext;
  let released = 0;
  const asked: AIApprovalRequest[] = [];
  const rows: Array<AuditEntry & { id: string }> = [];
  let approve = true;

  const run = (name: string, args: Record<string, unknown>) =>
    agentTools(ctx, undefined)
      .find(t => t.name === name)!
      .execute({ connection: 'k3s-lab', ...args }, ctx);

  beforeAll(async () => {
    manager = new KubeSessionManager(inProcessChannel, () => undefined);
    await manager.open('c1', readFileSync(kubeconfigPath!, 'utf8'));
    const broker = createConnectionBroker({
      offered: [{ id: 'c1', name: 'k3s-lab', dialect: 'kubernetes', kind: 'kubernetes' }],
      getConfig: () => undefined,
      ensureAdapter: async () => {},
      releaseImplicit: async () => {},
      buildDb: () => undefined,
      // The user explicitly raised this cluster: content may be read.
      policyFor: () => 'full',
      openRemote: (_kind, id) =>
        createKubeAccess(id, {
          open: async () => ({
            ok: true,
            cluster: {
              sessions: manager,
              name: 'k3s-lab',
              environment: 'development',
              readOnly: false,
              kubectlEnabled: () => false,
              startKubectl: async () => {
                throw new Error('not used here');
              },
              release: () => void released++
            }
          })
        })
    });
    const authorize = createAuthorizer({
      getSettings: async () => ({ connectionAccess: { c1: 'read-write' }, actionMode: 'default' }),
      getConfig: id => broker.remoteConfig(id),
      hasGrant: () => false,
      storeGrant: () => {},
      requestApproval: async request => {
        asked.push(request);
        return { callId: request.callId, decision: approve ? 'approve' : 'decline' };
      },
      audit: {
        record(entry) {
          const id = `a${rows.length + 1}`;
          rows.push({ ...entry, id });
          return id;
        },
        complete(id, result) {
          const row = rows.find(r => r.id === id);
          if (row) Object.assign(row, result);
        }
      },
      turnId: 't1'
    });
    ctx = toolContext({
      db: undefined,
      broker,
      authorize,
      remoteWriteEnabled: { ssh: false, kubernetes: true }
    });
  });

  afterAll(async () => {
    await ctx?.broker?.release();
    manager?.closeAll();
  });

  it('kube_get summary lists the pods and is not audited', async () => {
    const r = await run('kube_get', { kind: 'pods', namespace: ns });
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain('Source: cluster "k3s-lab" (development)');
    expect(r.content).toContain('ticker');
    expect(rows).toHaveLength(0);
  });

  it('kube_get yaml of a Secret never carries its values, at "full"', async () => {
    const r = await run('kube_get', {
      kind: 'secret',
      name: 'creds',
      namespace: ns,
      output: 'yaml'
    });
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain('password');
    expect(r.content).not.toContain('hunter2');
    expect(r.content).not.toContain('aHVudGVyMg');
    expect(rows.at(-1)).toMatchObject({
      kind: 'kubernetes',
      tier: 'read',
      decision: 'allowed',
      outcome: 'ok'
    });
  });

  it('kube_get describe gives the object and its events', async () => {
    const r = await run('kube_get', {
      kind: 'pod',
      name: 'ticker',
      namespace: ns,
      output: 'describe'
    });
    expect(r.content).toContain('kind: Pod');
    expect(r.content).toContain('Events:');
  });

  it('kube_logs reads the tail of a pod log', async () => {
    const r = await run('kube_logs', { namespace: ns, pod: 'ticker', tailLines: 5 });
    expect(r.isError).toBeFalsy();
    expect(r.content).toMatch(/tick \d+/);
    expect(r.content).toContain('container main');
  });

  it('kube_write with dryRun previews on the server, is audited as a read and changes nothing', async () => {
    const before = asked.length;
    const r = await run('kube_write', {
      action: 'create',
      dryRun: true,
      manifest: `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: assistant-tool-preview\n  namespace: ${ns}\ndata:\n  a: b\n`
    });
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain('Preview only');
    expect(asked).toHaveLength(before); // a free read: nobody was asked
    expect(rows.at(-1)).toMatchObject({ tier: 'read', outcome: 'ok' });
    const listed = await run('kube_get', { kind: 'cm', namespace: ns });
    expect(listed.content).not.toContain('assistant-tool-preview');
  });

  it('a real change asks first; declined it runs nothing, approved it runs and is audited', async () => {
    const args = { action: 'scale', kind: 'deployment', name: 'web', namespace: ns, replicas: 1 };
    approve = false;
    const declined = await run('kube_write', args);
    expect(declined.isError).toBe(true);
    expect(declined.content).toContain('declined');
    expect(asked.at(-1)).toMatchObject({
      kind: 'kubernetes',
      tier: 'write',
      connectionName: 'k3s-lab'
    });

    approve = true;
    const ok = await run('kube_write', args);
    expect(ok.isError).toBeFalsy();
    expect(ok.content).toContain('Done');
    expect(rows.at(-1)).toMatchObject({
      kind: 'kubernetes',
      tier: 'write',
      decision: 'approved',
      outcome: 'ok'
    });
  });
});
