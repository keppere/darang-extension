import type { Client } from 'ssh2';

/**
 * Turn Nagle off on the connection's socket. SSH is request/response (every
 * SFTP call, every keystroke echo), and with Nagle on, each small request
 * waits for the delayed ACK of the last — about 40 ms a round trip in
 * Electron's utility process, which made a 5000-file folder take seconds to
 * list and minutes to delete. OpenSSH sets TCP_NODELAY on interactive
 * sessions for the same reason. (A hop through a jump host is a channel,
 * not a socket: only the first hop's TCP connection has the option.)
 */
export function noDelay(client: Client): void {
  client.setNoDelay(true);
}
