import { defineMainExtension } from '@host/main/define';
import { manifest } from '../manifest';
import { kubeKindCore } from '../shared/kindCore';

/** What quit stops: the local kubectl runs and the cluster terminals (set once the extension activated). */
let stopOnQuit: (() => Promise<void>) | undefined;

export const kubernetesMain = defineMainExtension({
  kind: 'connection-kind',
  manifest,
  core: kubeKindCore,
  // Loaded here, not at module scope: the registration list must load in plain Node (registry.test.ts), and the
  // handlers reach the sync service, the sealed store and Electron's utility processes.
  async activate(ctx) {
    const [
      { registerKubeHandlers, kubeTunnelProvider },
      { kubeSessions, kubectlRunner, terminalManager, setKubeWorkers },
      { sweepStaleKubeconfigs },
      { createKubeAccess },
      { kubeTools },
      { KUBE_PROMPT_HINT }
    ] = await Promise.all([
      import('./handlers'),
      import('./kubeSessions'),
      import('./kubectl'),
      import('./ai/kubeAccess'),
      import('./ai/kubeTools'),
      import('./ai/promptHint')
    ]);
    setKubeWorkers(ctx.workers);
    registerKubeHandlers(ctx.ipc);
    ctx.tunnels.register(kubeTunnelProvider);
    // A reset master key or a workspace switch: the clusters were opened with credentials, or for an owner, now gone.
    ctx.sessions.onCloseAll(() => {
      void kubeSessions.closeAll();
      terminalManager.closeAll();
    });
    // The assistant's own view of a cluster, and its Kubernetes tools.
    ctx.ai.registerAccess('kubernetes', clusterId => createKubeAccess(clusterId));
    ctx.ai.registerTools(kubeTools, KUBE_PROMPT_HINT);
    // A local kubectl keeps a kubeconfig on disk for one command; one that a crash left behind goes now.
    sweepStaleKubeconfigs();
    stopOnQuit = async () => {
      // Closed here, before the workers die with the app, so a request still in flight (a metrics poll) ends as
      // closed on purpose rather than as a worker that stopped unexpectedly (UAT G-3).
      const closed = kubeSessions.closeAll();
      kubectlRunner.stopAll();
      terminalManager.closeAll();
      await closed;
    };
  },
  async deactivate() {
    await stopOnQuit?.();
  }
});
