/** A host as people write it: an IPv6 address in brackets before a port, and no port when it is SSH's own. */
export function hostAndPort({ host, port }: { host: string; port?: number }): string {
  if (!port || port === 22) return host;
  return `${host.includes(':') ? `[${host}]` : host}:${port}`;
}
