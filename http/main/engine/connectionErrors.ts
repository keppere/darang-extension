import { errorCode, errorMessage } from '@shared/utils/errors';

/** Node tries every address of a name and wraps the failures; the first says what is wrong. */
function rootOf(err: unknown): unknown {
  return err instanceof AggregateError && err.errors.length > 0 ? err.errors[0] : err;
}

/** An error whose message is for the user as it is. */
export class ExplainedError extends Error {}

const asSentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** What to tell the user about a connection that failed. `host` is the one that was dialled, with its port. */
export function connectionErrorText(err: unknown, host: string): string {
  return asSentence(explain(err, host));
}

/** The same, for a connection through the saved host or cluster `route`, when that has no explanation of its own. */
export function routedErrorText(err: unknown, host: string, route: string): string {
  switch (errorCode(rootOf(err)) ?? errorCode(err)) {
    // Of the tunnel's own socket: the server is never dialled from here.
    case 'ENOENT':
    case 'ECONNREFUSED':
    case 'EACCES':
      return `Nothing was sent to ${host}: the way through "${route}" is closed.`;
    case 'ECONNRESET':
    case 'EPIPE':
      return `The connection through "${route}" ended without a reply. ${host} may not be reachable from there.`;
    default:
      return connectionErrorText(err, host);
  }
}

function explain(err: unknown, host: string): string {
  const root = rootOf(err);
  const code = errorCode(root) ?? errorCode(err);
  switch (code) {
    case 'ECONNREFUSED':
      return `Nothing accepts connections at ${host}.`;
    case 'ENOTFOUND':
      return `No address was found for ${host}. Check the name.`;
    case 'EAI_AGAIN':
      return `The name ${host} could not be looked up. Check your network connection.`;
    case 'ETIMEDOUT':
      return `${host} did not answer.`;
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return `${host} cannot be reached from this network.`;
    case 'ECONNRESET':
    case 'EPIPE':
      return `${host} closed the connection without a reply.`;
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
      return `The certificate of ${host} is self-signed, and this computer does not trust it.`;
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'UNABLE_TO_GET_ISSUER_CERT':
    case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
      return `The certificate of ${host} was issued by an authority this computer does not trust.`;
    case 'CERT_HAS_EXPIRED':
      return `The certificate of ${host} has expired.`;
    case 'CERT_NOT_YET_VALID':
      return `The certificate of ${host} is not valid yet. Check this computer's clock.`;
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
      return `The certificate of ${host} was issued for another name.`;
    case 'ERR_SSL_WRONG_VERSION_NUMBER':
    case 'EPROTO':
      return `${host} does not speak HTTPS on this port. Try http://.`;
    case 'ERR_SSL_TLSV1_ALERT_CERTIFICATE_REQUIRED':
    case 'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED':
      return `${host} asks for a client certificate.`;
    case 'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA':
    case 'ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE':
      return `${host} refused the client certificate.`;
    case 'HPE_HEADER_OVERFLOW':
      return `The reply of ${host} has longer headers than Darang reads.`;
    default:
      return code?.startsWith('HPE_')
        ? `${host} sent something that is not a valid HTTP reply.`
        : `The request to ${host} failed: ${errorMessage(root) || code || 'unknown error'}`;
  }
}
