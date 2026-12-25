import type { DbTunnel } from './dbTunnel';

/** What a driver reports when its connection was cut, as opposed to the server answering "no" (a SQLSTATE, `ER_…`). */
function isDroppedConnection(err: Error): boolean {
  const code = (err as { code?: unknown }).code;
  if (typeof code !== 'string') return true;
  return code !== 'ECANCEL' && /^(E[A-Z]+|PROTOCOL_CONNECTION_LOST)$/.test(code);
}

/**
 * The driver's error for a database connection whose SSH tunnel is gone, in words the user can act on.
 *
 * Once the SSH session ends the tunnel removes its socket, so the pool's next connect fails with
 * `connect ENOENT /tmp/darang-tunnel-…/s.sock`, and the sockets already open fail with a bare "Connection
 * terminated unexpectedly". Neither says what happened. Any other error (a syntax error, a cancelled
 * query, a missing CA file) comes back as it was. The message must keep matching `isConnectionLostError`
 * (`shared/utils/connectionLost.ts`): that is what turns the connection's dot from green.
 */
export function explainLostTunnel(
  err: unknown,
  tunnel: Pick<DbTunnel, 'socketPath' | 'closed'>,
  hostName: string
): unknown {
  if (!(err instanceof Error) || !isDroppedConnection(err)) return err;
  const namesSocket = tunnel.socketPath !== '' && err.message.includes(tunnel.socketPath);
  // A missing file that is not the socket (a TLS certificate) is that file's problem.
  const isOtherMissingFile = (err as { code?: unknown }).code === 'ENOENT' && !namesSocket;
  if (isOtherMissingFile || (!tunnel.closed && !namesSocket)) return err;
  return Object.assign(
    new Error(
      `The SSH tunnel to "${hostName}" was closed, so the database cannot be reached. ` +
        'Run it again to reconnect through the SSH host once it is reachable.'
    ),
    { code: 'SSH_TUNNEL' }
  );
}

/**
 * Whether a failed connect is the SSH tunnel's doing: the code `explainLostTunnel` gives a dropped tunnel, or a message
 * the tunnel itself wrote ("SSH tunnel: …"). The connection test files these under its tunnel step.
 */
export function isSshTunnelError(code: string | undefined, message: string): boolean {
  return code === 'SSH_TUNNEL' || /^SSH tunnel\b/i.test(message);
}
