import { FORBIDDEN_PREFIX } from '@ext/kubernetes/shared/kubeErrorText';

/** An error from the cluster's API, or from reaching it. `status` is the HTTP status, when there was one. */
export class KubeApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** Kubernetes' own `reason` (`Forbidden`, `NotFound`, `Expired`…) or a Node error code (`ECONNREFUSED`). */
    readonly reason?: string
  ) {
    super(message);
    this.name = 'KubeApiError';
  }
}

const NODE_MESSAGES: Record<string, string> = {
  ECONNREFUSED: 'The cluster refused the connection. Is the API server running and reachable?',
  ENOTFOUND:
    'The cluster address could not be found. Check the server URL and your network or VPN.',
  EAI_AGAIN: 'The cluster address could not be looked up. Check your network or VPN.',
  ETIMEDOUT: 'The cluster did not answer in time. Check your network or VPN.',
  ECONNRESET: 'The connection to the cluster was cut.',
  EHOSTUNREACH: 'The cluster cannot be reached from this network.',
  CERT_HAS_EXPIRED: "The cluster's certificate has expired.",
  DEPTH_ZERO_SELF_SIGNED_CERT:
    "The cluster's certificate is self-signed and its CA is not in the kubeconfig.",
  SELF_SIGNED_CERT_IN_CHAIN: "The cluster's certificate chain includes an untrusted CA.",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE:
    "The cluster's certificate is not signed by a CA in the kubeconfig.",
  ERR_TLS_CERT_ALTNAME_INVALID: "The cluster's certificate is not valid for the address used."
};

/** What a person should read for a failure to reach the cluster, or `undefined` if it is not a known one. */
export function describeNetworkError(err: unknown): KubeApiError | undefined {
  const code = (err as { code?: string } | undefined)?.code;
  if (!code) return undefined;
  const message = NODE_MESSAGES[code];
  return message ? new KubeApiError(message, undefined, code) : undefined;
}

/** What a person should read for an HTTP failure from the API. */
export function describeStatus(status: number, apiMessage?: string, reason?: string): string {
  switch (status) {
    case 401:
      return 'The cluster did not accept these credentials (401). The token may have expired.';
    case 403:
      return `${FORBIDDEN_PREFIX}${apiMessage ? `: ${apiMessage}` : '.'}`;
    case 404:
      return apiMessage || 'Not found (404).';
    case 410:
      return 'That list is out of date; reload it.';
    default:
      return apiMessage || `The cluster answered ${status}${reason ? ` ${reason}` : ''}.`;
  }
}

/** What to tell a person whose local port could not be opened for lack of permission. */
export function portPermissionMessage(port: number): string {
  if (port > 0 && port <= 1024) {
    return `Port ${port} on this computer needs administrator rights. Choose a port above 1024.`;
  }
  return port > 0
    ? `This computer does not allow opening port ${port}: permission denied.`
    : 'This computer does not allow opening a local port: permission denied.';
}
