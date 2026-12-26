import {
  unusedCallOp,
  unusedCloseStream,
  unusedOpenStream,
  unusedStartJob
} from '@host/main/testing/dialectOps';
import { expect, it, vi } from 'vitest';
import { log as rootLog } from '@host/main/log';

const registeredWith: unknown[] = [];
const kubeTunnelProvider = { id: 'kubernetes' };
vi.mock('./handlers', () => ({
  registerKubeHandlers: (ipc: unknown) => registeredWith.push(ipc),
  kubeTunnelProvider
}));
const closeSessions = vi.fn();
const closeTerminals = vi.fn();
const stopKubectl = vi.fn();
vi.mock('./kubeSessions', () => ({
  kubeSessions: { closeAll: closeSessions },
  kubectlRunner: { stopAll: stopKubectl },
  terminalManager: { closeAll: closeTerminals },
  setKubeWorkers: vi.fn()
}));
const sweepStaleKubeconfigs = vi.fn();
vi.mock('./kubectl', () => ({ sweepStaleKubeconfigs }));
const createKubeAccess = vi.fn();
vi.mock('./ai/kubeAccess', () => ({ createKubeAccess }));
const kubeTools = [{ name: 'kube_get' }];
vi.mock('./ai/kubeTools', () => ({ kubeTools }));
vi.mock('./ai/promptHint', () => ({ KUBE_PROMPT_HINT: 'the Kubernetes paragraph' }));

const { kubernetesMain } = await import('./index');

it('registers the handlers, tunnel and assistant access, closes clusters when core asks and stops runs at quit', async () => {
  const ipc = { handle: vi.fn(), trustedHandle: vi.fn() };
  let closer: (() => void) | undefined;
  const tunnels: unknown[] = [];
  const accesses: Array<{ kind: string; open: (id: string) => unknown }> = [];
  const tools: unknown[] = [];
  const hints: Array<string | undefined> = [];
  await kubernetesMain.activate({
    ipc,
    log: rootLog.child('test'),
    sessions: {
      onCloseAll: close => {
        closer = close;
        return { dispose: () => undefined };
      }
    },
    tunnels: {
      lease: vi.fn(),
      register: provider => {
        tunnels.push(provider);
        return { dispose: () => undefined };
      }
    },
    dialects: {
      register: () => ({ dispose: () => undefined }),
      callOp: unusedCallOp,
      openStream: unusedOpenStream,
      closeStream: unusedCloseStream,
      startJob: unusedStartJob
    },
    kinds: { register: () => ({ dispose: () => undefined }) },
    shared: { register: () => ({ dispose: () => undefined }) },
    workers: { fork: vi.fn() },
    ai: {
      registerAccess: (kind, open) => {
        accesses.push({ kind, open });
        return { dispose: () => {} };
      },
      registerTools: (registered, hint) => {
        tools.push(...registered);
        hints.push(hint);
        return { dispose: () => {} };
      }
    }
  });
  expect(registeredWith).toEqual([ipc]);
  expect(tunnels).toEqual([kubeTunnelProvider]);
  expect(accesses.map(a => a.kind)).toEqual(['kubernetes']);
  void accesses[0].open('k1');
  expect(createKubeAccess).toHaveBeenCalledWith('k1');
  expect(tools).toEqual(kubeTools);
  expect(hints).toEqual(['the Kubernetes paragraph']);
  expect(sweepStaleKubeconfigs).toHaveBeenCalledTimes(1);

  closer?.();
  expect(closeSessions).toHaveBeenCalledTimes(1);
  expect(closeTerminals).toHaveBeenCalledTimes(1);
  kubernetesMain.deactivate?.();
  expect(stopKubectl).toHaveBeenCalledTimes(1);
  expect(closeTerminals).toHaveBeenCalledTimes(2);
});
