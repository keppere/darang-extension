import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { KubeSessionManager, type KubeWorkerChannel } from '../KubeSessionManager';
import { createKubeWorkerHost } from '../workerHost';
import { createKubeAccess, type KubeAccess } from './kubeAccess';

/**
 * The assistant's cluster access against a real Kubernetes API server (k3s): the Table format behind `list`, the
 * non-terminal exec protocol, logs, server-side dry runs, and that no stream outlives its answer.
 *
 *   docker run -d --name darang-k3s --label darang.lab=1 --privileged -p 127.0.0.1:16443:6443 \
 *     -v darang-k3s-data:/var/lib/rancher/k3s rancher/k3s:v1.30.4-k3s1 server --disable traefik --tls-san 127.0.0.1
 *   kubectl apply -f extensions/kubernetes/main/testing/cluster-fixtures.yaml      (see .claude/skills/lab/SKILL.md)
 *   KUBE_TEST_KUBECONFIG=<kubeconfig with the server rewritten to 16443> \
 *     npx vitest run extensions/kubernetes/main/ai/kubeAccess.integration.test.ts
 *
 * Skipped without `KUBE_TEST_KUBECONFIG`; not run in CI (no cluster there).
 */
const kubeconfigPath = process.env.KUBE_TEST_KUBECONFIG;
const ns = 'darang-uat';

/** A worker that runs in this process: the manager and the worker's logic, with no Electron between them. */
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

describe.skipIf(!kubeconfigPath)('the assistant on a real cluster', () => {
  let manager: KubeSessionManager;
  let access: KubeAccess;
  let released = 0;
  const windowEvents: KubeStreamEvent[] = [];

  beforeAll(async () => {
    manager = new KubeSessionManager(inProcessChannel, (_owner, message) => {
      if ('streamId' in message) windowEvents.push(message);
    });
    await manager.open('c1', readFileSync(kubeconfigPath!, 'utf8'));
    const result = await createKubeAccess('c1', {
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
    });
    if (!result.ok) throw new Error(result.error);
    access = result.access;
  });

  afterAll(() => {
    access?.close();
    manager?.closeAll();
  });

  it('lists namespaces and pods by short name', async () => {
    expect(await access.namespaces()).toContain(ns);
    const pods = await access.list({ kind: 'po', namespace: ns });
    expect(pods.columns).toContain('Name');
    expect(pods.items.map(i => i.name)).toContain('ticker');
    const deployments = await access.list({ kind: 'deployments.apps', namespace: ns });
    expect(deployments.items.map(i => i.name)).toContain('web');
  });

  it('reads a Secret without its values, and lists its name', async () => {
    const secret = await access.get({
      kind: 'secret',
      name: 'creds',
      namespace: ns,
      format: 'yaml'
    });
    expect(secret.text).toContain('password');
    expect(secret.text).not.toContain('hunter2');
    expect(secret.text).not.toContain('aHVudGVyMg');
    const json = await access.get({
      kind: 'secrets',
      name: 'creds',
      namespace: ns,
      format: 'json'
    });
    expect(json.text).not.toContain('hunter2');
    const names = await access.list({ kind: 'secrets', namespace: ns });
    expect(names.items.map(i => i.name)).toContain('creds');
    expect(JSON.stringify(names)).not.toContain('hunter2');
  });

  it('describes a pod with its events', async () => {
    const described = await access.describe({ kind: 'pod', name: 'ticker', namespace: ns });
    expect(described.object.text).toContain('kind: Pod');
    expect(described.events).toBeDefined();
    const events = await access.events({ namespace: ns });
    expect(events.items.length).toBeGreaterThan(0);
  });

  it('answers an RBAC question', async () => {
    expect(await access.rbacCan({ verb: 'get', resource: 'pods', namespace: ns })).toMatchObject({
      allowed: true
    });
  });

  it('reads the tail of a log and ends', async () => {
    const logs = await access.logs({ namespace: ns, pod: 'ticker', tailLines: 5 });
    expect(logs.container).toBe('main');
    expect(logs.text).toMatch(/tick \d+/);
    expect(logs.lines).toBeLessThanOrEqual(5);
    expect(logs.endedBy).toBe('completed');
  });

  it('runs a command without a terminal: stdout, stderr and the exit code apart', async () => {
    const result = await access.exec({
      namespace: ns,
      pod: 'ticker',
      command: ['sh', '-c', 'echo out; echo err >&2; exit 3']
    });
    expect(result).toMatchObject({
      stdout: 'out\n',
      stderr: 'err\n',
      exitCode: 3,
      endedBy: 'completed'
    });
    expect(
      (await access.exec({ namespace: ns, pod: 'ticker', command: 'echo "two words"' })).stdout
    ).toBe('two words\n');
  });

  it('gives up on a command that does not end, and leaves nothing running', async () => {
    const result = await access.exec({
      namespace: ns,
      pod: 'ticker',
      command: ['sleep', '30'],
      timeoutMs: 1000
    });
    expect(result).toMatchObject({ endedBy: 'timeout', timedOut: true });
    expect(result.exitCode).toBeUndefined();
  });

  it('previews a change on the server and does not make it', async () => {
    const preview = await access.write(
      {
        type: 'create',
        yaml: `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: assistant-preview\n  namespace: ${ns}\ndata:\n  a: b\n`,
        namespace: ns,
        dryRun: false
      },
      { dryRun: true }
    );
    expect(preview.dryRun).toBe(true);
    const names = await access.list({ kind: 'cm', namespace: ns });
    expect(names.items.map(i => i.name)).not.toContain('assistant-preview');
  });

  it('shows no stream to a window, and holds none open', () => {
    expect(windowEvents).toEqual([]);
    expect(manager.isWatchedOrVisible('c1')).toBe(false);
  });

  it('gives the cluster back on close', () => {
    access.close();
    expect(released).toBe(1);
  });
});
