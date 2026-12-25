/** The public suffix of a canonical host name: `co.uk` for `shop.example.co.uk`. */
export type PublicSuffixLookup = (host: string) => string;

export const isIpAddress = (host: string): boolean =>
  host.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);

/** The name as `URL` writes hosts (lower case, punycode), or `undefined` if it is not one. */
export function canonicalHost(host: string): string | undefined {
  if (host === '' || /[/?#\\@:\s%]/.test(host)) return undefined;
  const url = `http://${host}/`;
  return URL.canParse(url) ? new URL(url).hostname : undefined;
}

/**
 * Reads a list in the format of publicsuffix.org, private section included: customers of one hosting domain must not
 * share cookies. A name no rule covers has its last label as suffix, as the format says. A name that ends in a dot (fully
 * qualified) keeps it, and one with an empty label is its own suffix.
 */
export function parsePublicSuffixList(list: string): PublicSuffixLookup {
  const suffixes = new Set<string>();
  const wildcards = new Set<string>();
  const exceptions = new Set<string>();
  for (const line of list.split('\n')) {
    const rule = line.trim().split(/\s/, 1)[0];
    if (rule === '' || rule.startsWith('//')) continue;
    const [target, name] = rule.startsWith('!')
      ? [exceptions, rule.slice(1)]
      : rule.startsWith('*.')
        ? [wildcards, rule.slice(2)]
        : [suffixes, rule];
    const host = canonicalHost(name);
    if (host !== undefined) target.add(host);
  }
  const suffixOf = (labels: readonly string[]): string => {
    for (let index = 0; index < labels.length; index++) {
      const candidate = labels.slice(index).join('.');
      const parent = labels.slice(index + 1).join('.');
      if (exceptions.has(candidate)) return parent;
      if (suffixes.has(candidate) || wildcards.has(parent)) return candidate;
    }
    return labels[labels.length - 1];
  };
  return host => {
    const end = host.endsWith('.') ? '.' : '';
    const labels = host.slice(0, host.length - end.length).split('.');
    return labels.includes('') ? host : suffixOf(labels) + end;
  };
}

/** The domain someone registered, or the host itself if it is an address or a public suffix. */
export function registrableDomain(host: string, publicSuffixOf: PublicSuffixLookup): string {
  if (isIpAddress(host)) return host;
  const suffix = publicSuffixOf(host);
  if (suffix === host) return host;
  const label = host
    .slice(0, -suffix.length - 1)
    .split('.')
    .at(-1);
  return `${label}.${suffix}`;
}
