/**
 * Why a channel (shell, exec, SFTP) couldn't open, in words for the user.
 *
 * Every tab on a host is a channel on one connection, and OpenSSH allows 10 of
 * them by default (MaxSessions) — past that it answers "administratively
 * prohibited", which says nothing useful to anyone.
 */
export function channelError(what: string, err: Error): string {
  if (/administratively prohibited|open failed/i.test(err.message)) {
    return `Could not open ${what}: the server's limit on sessions per connection (MaxSessions) is reached. Close a terminal, Monitor or SFTP tab on this host and try again.`;
  }
  return `Could not open ${what}: ${err.message}`;
}
