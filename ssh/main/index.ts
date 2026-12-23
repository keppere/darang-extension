import { defineMainExtension } from '@host/main/define';
import { manifest } from '../manifest';
import { sshKindCore } from '../shared/kindCore';

export const sshMain = defineMainExtension({
  kind: 'connection-kind',
  manifest,
  core: sshKindCore,
  // Loaded here, not at module scope: the registration list must load in plain Node (registry.test.ts), and the
  // handlers reach the sync service and the sealed store, which need Electron.
  async activate(ctx) {
    const [
      { registerSshHandlers, sshTunnelProvider },
      { sshSessionManager },
      { createSshAccess },
      { sshTools },
      { SSH_PROMPT_HINT }
    ] = await Promise.all([
      import('./handlers'),
      import('./SshSessionManager'),
      import('./ai/sshAccess'),
      import('./ai/sshTools'),
      import('./ai/promptHint')
    ]);
    sshSessionManager.useWorkers(ctx.workers);
    registerSshHandlers(ctx.ipc);
    ctx.tunnels.register(sshTunnelProvider);
    ctx.sessions.onCloseAll(() => sshSessionManager.closeAll());
    // The assistant's own headless session on a host, and its SSH tools.
    ctx.ai.registerAccess('ssh', hostId => createSshAccess(hostId));
    ctx.ai.registerTools(sshTools, SSH_PROMPT_HINT);
  }
});
