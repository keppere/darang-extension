/** An address a proxy can have, or `undefined`. A user name in it would be saved and shown as plain text. */
export function parseProxyUrl(text: string): URL | undefined {
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : undefined;
  if (!url || !/^https?:$/.test(url.protocol)) return undefined;
  const isBare = url.pathname === '/' && url.search === '' && url.hash === '';
  return isBare && url.username === '' && url.password === '' ? url : undefined;
}

/** Without the brackets of an IPv6 address, and in lower case. */
const plainHost = (host: string): string => host.replace(/^\[|\]$/g, '').toLowerCase();

const PORT_OF: Record<string, string> = { 'http:': '80', 'https:': '443' };

/**
 * Whether `url` is reached without the proxy. An entry is a host, a domain with everything under it (`.example.com` or
 * `*.example.com`), or `*` for all, each with an optional `:port`.
 */
export function bypassesProxy(url: URL, bypass: readonly string[]): boolean {
  const host = plainHost(url.hostname);
  const port = url.port || PORT_OF[url.protocol];
  return bypass.some(entry => {
    // An IPv6 address has colons of its own: it takes a port only in brackets.
    const [, name, entryPort] =
      /^(\[[^\]]*\]|[^:]*)(?::(\d+))?$/.exec(entry.trim()) ?? ([entry, entry.trim()] as const);
    if (name === '' || (entryPort !== undefined && entryPort !== port)) return false;
    const wanted = plainHost(name);
    if (wanted === '*' || wanted === host) return true;
    const domain = wanted.startsWith('*.') ? wanted.slice(1) : wanted;
    return domain.startsWith('.') && (host.endsWith(domain) || host === domain.slice(1));
  });
}
