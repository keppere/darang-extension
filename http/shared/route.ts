import type { KubeTunnelConfig, SshTunnelConfig } from '@shared/types/connection.types';
import { isRecord } from '@shared/utils/guards';

/**
 * The saved host or cluster an environment's requests go through: one of them, in the fields a database connection uses,
 * which is what the host leases a tunnel by. A cluster route also names the Service or pod it ends at.
 */
export type HttpRoute =
  | { sshTunnel: SshTunnelConfig; kubeTunnel?: undefined }
  | { kubeTunnel: KubeTunnelConfig; sshTunnel?: undefined };

export interface RouteProblem {
  field: 'route' | 'routeNamespace' | 'routeName' | 'routePort';
  message: string;
}

/** A port by number, or by the name a Service or pod gives it. */
function isKubePort(port: unknown): port is number | string {
  if (typeof port === 'number') return Number.isInteger(port) && port >= 1 && port <= 65535;
  return typeof port === 'string' && /^(?=.*[a-z])[a-z0-9-]{1,15}$/.test(port);
}

/** A port as it was typed: `8080` is a number, `http` a name. */
export const parseKubePort = (text: string): number | string =>
  /^\d+$/.test(text.trim()) ? Number(text.trim()) : text.trim();

/** What is still missing from a route that is being edited. */
export function routeProblems({ sshTunnel, kubeTunnel }: HttpRoute): RouteProblem[] {
  if (sshTunnel) {
    return sshTunnel.hostId === '' ? [{ field: 'route', message: 'Choose a host.' }] : [];
  }
  const problems: RouteProblem[] = [];
  if (kubeTunnel.clusterId === '') problems.push({ field: 'route', message: 'Choose a cluster.' });
  if (kubeTunnel.namespace === '') {
    problems.push({ field: 'routeNamespace', message: 'Enter the namespace.' });
  }
  if (kubeTunnel.name === '') {
    problems.push({ field: 'routeName', message: 'Enter the name.' });
  }
  if (!isKubePort(kubeTunnel.port)) {
    problems.push({ field: 'routePort', message: 'Enter a port number or name.' });
  }
  return problems;
}

/** A stored route, or `undefined` when this version cannot tell where it leads. */
export function readRoute(value: unknown): HttpRoute | undefined {
  if (!isRecord(value)) return undefined;
  const set = Object.keys(value).filter(key => value[key] !== undefined);
  const { sshTunnel, kubeTunnel } = value;
  if (set.length !== 1) return undefined;
  if (isRecord(sshTunnel) && typeof sshTunnel.hostId === 'string') {
    const route: HttpRoute = { sshTunnel: { ...sshTunnel, hostId: sshTunnel.hostId.trim() } };
    return routeProblems(route).length === 0 ? route : undefined;
  }
  if (!isRecord(kubeTunnel)) return undefined;
  const { clusterId, namespace, kind, name, port } = kubeTunnel;
  if (
    typeof clusterId !== 'string' ||
    typeof namespace !== 'string' ||
    typeof name !== 'string' ||
    (kind !== 'service' && kind !== 'pod') ||
    !isKubePort(port)
  ) {
    return undefined;
  }
  const route: HttpRoute = {
    kubeTunnel: {
      ...kubeTunnel,
      clusterId: clusterId.trim(),
      namespace: namespace.trim(),
      kind,
      name: name.trim(),
      port
    }
  };
  return routeProblems(route).length === 0 ? route : undefined;
}

/** Names each field, so what a later version stored in a route does not reach the window. */
export const routeFormOf = ({ sshTunnel, kubeTunnel }: HttpRoute): HttpRoute =>
  sshTunnel
    ? { sshTunnel: { hostId: sshTunnel.hostId } }
    : {
        kubeTunnel: {
          clusterId: kubeTunnel.clusterId,
          namespace: kubeTunnel.namespace,
          kind: kubeTunnel.kind,
          name: kubeTunnel.name,
          port: kubeTunnel.port
        }
      };

/** The route after an edit. What a later version stored beside the edited fields stays. */
export function changedRoute(
  stored: HttpRoute | undefined,
  form: HttpRoute | undefined
): HttpRoute | undefined {
  if (!form) return undefined;
  // What is stored beside the fields is about that host or cluster, not about another.
  const kept = stored && routeItemId(stored) === routeItemId(form) ? stored : undefined;
  return form.sshTunnel
    ? { sshTunnel: { ...kept?.sshTunnel, ...form.sshTunnel } }
    : { kubeTunnel: { ...kept?.kubeTunnel, ...form.kubeTunnel } };
}

/** The saved host or cluster. */
export const routeItemId = ({ sshTunnel, kubeTunnel }: HttpRoute): string =>
  sshTunnel ? sshTunnel.hostId : kubeTunnel.clusterId;

/**
 * Why nothing for `origin` may enter this route. A host dials whatever address it is asked for. A cluster route ends at
 * one Service or pod whatever the address says, so it carries the environment's own origin and nothing else.
 */
export function routeRefusal(
  { kubeTunnel }: HttpRoute,
  baseOrigin: string | undefined,
  origin: string
): string | undefined {
  if (!kubeTunnel || origin === baseOrigin) return undefined;
  const what = kubeTunnel.kind === 'service' ? 'Service' : 'pod';
  return (
    `Nothing was sent to ${origin}: this environment goes through the ${what} ${kubeTunnel.namespace}/${kubeTunnel.name} ` +
    `of a cluster, which only answers for the base URL${baseOrigin ? '' : ', and that is not set'}.`
  );
}
