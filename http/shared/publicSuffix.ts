import { getPublicSuffix } from 'tldts';

export const isIpAddress = (host: string): boolean =>
  host.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);

/** The name as `URL` writes hosts (lower case, punycode), or `undefined` if it is not one. */
export function canonicalHost(host: string): string | undefined {
  if (host === '' || /[/?#\\@:\s%]/.test(host)) return undefined;
  const url = `http://${host}/`;
  return URL.canParse(url) ? new URL(url).hostname : undefined;
}

/**
 * The public suffix of a canonical host name: `co.uk` for `shop.example.co.uk`. The list's private section counts too:
 * customers of one hosting domain must not share cookies. A name that ends in a dot (fully qualified) keeps it, and one
 * with an empty label is its own suffix.
 */
export function publicSuffixOf(host: string): string {
  const end = host.endsWith('.') ? '.' : '';
  const name = host.slice(0, host.length - end.length);
  if (name.split('.').includes('')) return host;
  const suffix = getPublicSuffix(name, { allowPrivateDomains: true, extractHostname: false });
  return suffix === null ? host : suffix + end;
}

/** The domain someone registered, or the host itself if it is an address or a public suffix. */
export function registrableDomain(host: string): string {
  if (isIpAddress(host)) return host;
  const suffix = publicSuffixOf(host);
  if (suffix === host) return host;
  const label = host
    .slice(0, -suffix.length - 1)
    .split('.')
    .at(-1);
  return `${label}.${suffix}`;
}
