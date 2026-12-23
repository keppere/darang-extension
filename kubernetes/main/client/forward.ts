import type {
  KubeForwardPair,
  KubeForwardTarget,
  KubeTunnelTarget
} from '@ext/kubernetes/shared/types';
import { KubeApiError, portPermissionMessage } from './errors';
import { checkForward } from './targetCheck';
import { openKubeTunnel, type KubeTunnel, type TunnelContext } from './tunnel';
import { errorMessage } from '@shared/utils/errors';

export interface OpenedForward {
  /** The pairs as bound: a requested local port of 0 is the port the system chose. */
  pairs: KubeForwardPair[];
  close(): void;
}

/** Close every listener even if one refuses: the others must not be left listening because of it. */
function closeAll(tunnels: KubeTunnel[]): void {
  for (const tunnel of tunnels) {
    try {
      tunnel.close();
    } catch {
      // already closed, or closing failed: the rest still close
    }
  }
}

/**
 * Forward local ports on 127.0.0.1 to a Service or pod, one listener per pair. If any listener cannot bind (the
 * port is taken), the ones already open are closed before the error is reported, so a failed forward leaves nothing
 * listening.
 */
export async function openLocalForward(
  ctx: TunnelContext,
  target: KubeForwardTarget,
  pairs: KubeForwardPair[],
  onProblem?: (message: string) => void
): Promise<OpenedForward> {
  checkForward(target, pairs);
  const opened: Array<{ tunnel: KubeTunnel; pair: KubeForwardPair }> = [];
  try {
    for (const pair of pairs) {
      const tunnelTarget: KubeTunnelTarget = { ...target, port: pair.remote };
      const tunnel = await openKubeTunnel(ctx, tunnelTarget, onProblem, { port: pair.local });
      opened.push({ tunnel, pair });
    }
  } catch (err) {
    closeAll(opened.map(o => o.tunnel));
    const code = (err as { code?: string; reason?: string }).code ?? (err as KubeApiError).reason;
    const msg = errorMessage(err);
    const failed = pairs[opened.length] ?? pairs[0];
    const port = failed?.local ?? 0;
    // The bind error arrives wrapped by the tunnel; say which port.
    if (code === 'EADDRINUSE' || /EADDRINUSE|address already in use/i.test(msg)) {
      throw new KubeApiError(
        port === 0
          ? 'No free port could be found on this computer.'
          : `Port ${port} on this computer is already in use.`,
        undefined,
        'EADDRINUSE'
      );
    }
    if (
      code === 'EACCES' ||
      /EACCES|permission denied/i.test(msg) ||
      msg.includes('needs administrator rights') ||
      msg.includes('does not allow opening')
    ) {
      throw new KubeApiError(portPermissionMessage(port), undefined, 'EACCES');
    }
    throw err;
  }
  return {
    pairs: opened.map(({ tunnel, pair }) => ({
      local: tunnel.port ?? pair.local,
      remote: pair.remote
    })),
    close: () => closeAll(opened.map(o => o.tunnel))
  };
}
