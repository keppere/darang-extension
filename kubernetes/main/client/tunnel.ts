import { createServer, type Server, type Socket } from 'node:net';
import { Writable } from 'node:stream';
import { PortForward, type KubeConfig } from '@kubernetes/client-node';
import type { KubeTunnelTarget } from '@ext/kubernetes/shared/types';
import { privateEndpoint } from '@host/main/privateEndpoint';
import { describeStatus, KubeApiError, portPermissionMessage } from './errors';
import { asPort, checkTarget } from './targetCheck';
import type { KubeHttp } from './http';
import { isRecord } from '@shared/utils/guards';

type Obj = Record<string, unknown>;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** A tunnel the database worker connects to: a private socket, whatever the pod behind it is called today. */
export interface KubeTunnel {
  /** The private socket; empty for a tunnel that listens on a loopback port. */
  socketPath: string;
  /** The loopback port actually bound, for a tunnel opened with `listen`. */
  port?: number;
  close(): void;
}

/** Where a tunnel listens: a private socket (the default), or a port on 127.0.0.1 for a person to use. */
export interface TunnelListen {
  /** `0` lets the system choose a free port. */
  port: number;
}

export interface TunnelContext {
  http: KubeHttp;
  config(): Promise<KubeConfig>;
}

export interface Forward {
  pod: string;
  port: number;
}

/** How long a resolved pod is reused for new connections: a pool opens several at once. */
const RESOLVE_TTL_MS = 3_000;

const enc = encodeURIComponent;

/** Which pod and which port on it a tunnel to `target` reaches right now. */
export async function resolveForward(http: KubeHttp, given: KubeTunnelTarget): Promise<Forward> {
  checkTarget(given);
  const target = { ...given, port: asPort(given.port) };
  const { namespace, name } = target;

  if (target.kind === 'pod') {
    const pod = await http.json<Obj>({
      path: `/api/v1/namespaces/${enc(namespace)}/pods/${enc(name)}`
    });
    return { pod: name, port: podPort(pod, target.port, name) };
  }

  const service = await http.json<Obj>({
    path: `/api/v1/namespaces/${enc(namespace)}/services/${enc(name)}`
  });
  const spec = isRecord(service.spec) ? service.spec : {};
  const ports = list(spec.ports).filter(isRecord);
  const wanted = target.port;
  const entry = ports.find(p =>
    typeof wanted === 'number' ? p.port === wanted : p.name === wanted
  );
  if (!entry) throw new KubeApiError(`Service ${name} has no port ${String(wanted)}.`);

  // The pods behind it, and what each EndpointSlice says the service port comes to on them.
  const slices = await http.json<{ items?: Obj[] }>({
    path: `/apis/discovery.k8s.io/v1/namespaces/${enc(namespace)}/endpointslices`,
    query: { labelSelector: `kubernetes.io/service-name=${name}` }
  });
  for (const slice of slices.items ?? []) {
    const slicePort = list(slice.ports)
      .filter(isRecord)
      .find(p => (p.name ?? '') === (entry.name ?? ''));
    const resolved = typeof slicePort?.port === 'number' ? slicePort.port : undefined;
    for (const endpoint of list(slice.endpoints).filter(isRecord)) {
      const conditions = isRecord(endpoint.conditions) ? endpoint.conditions : {};
      // Not ready (or going away) pods are not where connections should go; "unknown" counts as ready.
      if (conditions.ready === false || conditions.terminating === true) continue;
      const ref = isRecord(endpoint.targetRef) ? endpoint.targetRef : undefined;
      if (ref?.kind !== 'Pod' || !str(ref.name)) continue;
      // A Service that names no target port means its own port.
      const targetPort = entry.targetPort ?? entry.port;
      const port = resolved ?? (typeof targetPort === 'number' ? targetPort : undefined);
      if (port !== undefined) return { pod: ref.name as string, port };
      // A named target port on a server whose slices do not say: ask the pod.
      const pod = await http.json<Obj>({
        path: `/api/v1/namespaces/${enc(namespace)}/pods/${enc(ref.name as string)}`
      });
      return {
        pod: ref.name as string,
        port: podPort(pod, str(targetPort) ?? '', ref.name as string)
      };
    }
  }
  throw new KubeApiError(`Service ${name} has no ready pod to reach.`);
}

/** The container port a pod's port name stands for, or the number itself. */
function podPort(pod: Obj, port: string | number, podName: string): number {
  if (typeof port === 'number') return port;
  for (const container of list(isRecord(pod.spec) ? pod.spec.containers : []).filter(isRecord)) {
    for (const p of list(container.ports).filter(isRecord)) {
      if (p.name === port && typeof p.containerPort === 'number') return p.containerPort;
    }
  }
  throw new KubeApiError(`Pod ${podName} has no port named ${port}.`);
}

/**
 * What a failure of the connection to a pod should say. The WebSocket library words a refused upgrade as
 * "Unexpected server response: 403"; the rest of the app says "Not allowed (403)", and so does this.
 */
export function tunnelErrorText(err: Error): string {
  const refused = /Unexpected server response: (\d{3})/.exec(err.message);
  if (!refused) return err.message;
  const status = Number(refused[1]);
  return status === 403
    ? `${describeStatus(status)} This login may not forward ports to a pod.`
    : describeStatus(status);
}

/**
 * Listen on a private socket and send each connection through the API server's port-forward to a ready pod.
 * The pod is looked up again for new connections (briefly cached), so a Service survives a rollout; a
 * connection already open is the pod's own and ends with it. Resolving once up front makes a Service with
 * nothing behind it fail the connect itself, not the first query.
 */
export async function openKubeTunnel(
  ctx: TunnelContext,
  target: KubeTunnelTarget,
  onProblem: (message: string) => void = () => undefined,
  listen?: TunnelListen
): Promise<KubeTunnel> {
  const first = await resolveForward(ctx.http, target);

  let cached: { at: number; forward: Forward } | undefined = { at: Date.now(), forward: first };
  const forwardNow = async (): Promise<Forward> => {
    if (cached && Date.now() - cached.at < RESOLVE_TTL_MS) return cached.forward;
    const forward = await resolveForward(ctx.http, target);
    cached = { at: Date.now(), forward };
    return forward;
  };

  let closed = false;
  const sockets = new Set<Socket>();
  const closers = new Set<() => void>();
  const endpoint = listen ? { path: '', cleanup: () => undefined } : privateEndpoint();
  const server: Server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    void (async () => {
      try {
        const forward = await forwardNow();
        const config = await ctx.config();
        // What the pod says about a connection it could not make (nothing listening, a reset) arrives on the
        // forward's error channel: keep it, or all the user sees is a connection that closed.
        let saidSomething = false;
        const errors = new Writable({
          write(chunk: Buffer, _encoding, done) {
            // The channel also carries empty frames; one of those must not replace what was really said.
            const said = chunk.toString('utf8').trim();
            if (said) {
              saidSomething = true;
              if (/connection refused/i.test(said)) {
                onProblem(`Nothing is listening on port ${forward.port} in that pod.`);
              } else {
                onProblem(said.replace(/^Kubernetes tunnel:\s*/, ''));
              }
            }
            done();
          }
        });
        // `true`: the connection ends when the API server reports the stream's end.
        const ws = await new PortForward(config, true).portForward(
          target.namespace,
          forward.pod,
          [forward.port],
          socket,
          errors,
          socket
        );
        if (typeof ws === 'function') {
          socket.destroy();
          return;
        }
        // The other side gave up (or the tunnel was closed) while the forward was being made.
        if (closed || socket.destroyed) {
          ws.terminate();
          return;
        }
        const close = () => ws.terminate();
        closers.add(close);
        let clientGone = false;
        socket.on('close', () => (clientGone = true));
        ws.on('close', () => {
          closers.delete(close);
          // The cluster ended it (the pod stopped or was replaced), not the database driver: say so, because
          // all the driver can report is that its connection closed.
          if (!clientGone && !closed && !saidSomething) {
            onProblem(
              `The connection to pod ${forward.pod} was closed by the cluster (the pod stopped or was replaced).`
            );
          }
          socket.end();
        });
        ws.on('error', err => {
          onProblem(tunnelErrorText(err));
          socket.destroy();
        });
        socket.on('close', () => ws.terminate());
      } catch (err) {
        // The pod may be gone: the next connection looks again.
        cached = undefined;
        onProblem(tunnelErrorText(err as Error));
        socket.destroy();
      }
    })();
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      const bound = () => {
        server.off('error', reject);
        // After binding, an error (running out of descriptors, say) is reported, not thrown out of the process.
        server.on('error', err => onProblem(err.message.replace(/^Kubernetes tunnel:\s*/, '')));
        resolve();
      };
      // Loopback only: a forward made for a person is reachable by this machine and nothing else.
      if (listen) server.listen({ host: '127.0.0.1', port: listen.port }, bound);
      else server.listen(endpoint.path, bound);
    });
  } catch (err) {
    server.close();
    endpoint.cleanup();
    const nodeErr = err as { code?: string; message: string };
    if (
      listen &&
      (nodeErr.code === 'EACCES' || /EACCES|permission denied/i.test(nodeErr.message))
    ) {
      throw new KubeApiError(portPermissionMessage(listen.port), undefined, 'EACCES');
    }
    if (
      listen &&
      (nodeErr.code === 'EADDRINUSE' || /EADDRINUSE|address already in use/i.test(nodeErr.message))
    ) {
      throw new KubeApiError(
        listen.port === 0
          ? 'No free port could be found on this computer.'
          : `Port ${listen.port} on this computer is already in use.`,
        undefined,
        'EADDRINUSE'
      );
    }
    throw new KubeApiError(`Kubernetes tunnel: ${nodeErr.message}`, undefined, nodeErr.code);
  }

  const address = server.address();
  return {
    socketPath: endpoint.path,
    ...(listen && address && typeof address === 'object' ? { port: address.port } : {}),
    close: () => {
      if (closed) return;
      closed = true;
      server.close();
      for (const socket of sockets) socket.destroy();
      for (const close of closers) close();
      endpoint.cleanup();
    }
  };
}
