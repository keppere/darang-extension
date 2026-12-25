import {
  canonicalHost,
  isIpAddress,
  registrableDomain,
  type PublicSuffixLookup
} from './publicSuffix';
import { parseSetCookie, type ParsedSetCookie, type SameSite } from './setCookie';

/** What the cookie list shows. It has no value: that is read one cookie at a time, when the user reveals it. */
export interface CookieSummary {
  id: string;
  name: string;
  domain: string;
  path: string;
  /** Sent to `domain` only, not to the names under it. */
  isHostOnly: boolean;
  isSecure: boolean;
  isHttpOnly: boolean;
  sameSite: SameSite;
  /** Milliseconds since 1970; `undefined` lasts as long as the jar. */
  expiresAt?: number;
}

interface StoredCookie extends CookieSummary {
  value: string;
  /** Older cookies are sent, and make room, first. */
  sequence: number;
}

export interface CookieRequest {
  url: string;
  method: string;
  /** The addresses that redirected here, first to last. */
  redirectedFrom?: readonly string[];
  now: number;
}

const MAX_COOKIES_PER_DOMAIN = 50;
const MAX_COOKIES = 3000;
/** The longest a cookie may live, as in browsers. */
const MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);

function domainMatches(host: string, domain: string): boolean {
  return host === domain || (host.endsWith(`.${domain}`) && !isIpAddress(host));
}

function pathMatches(path: string, cookiePath: string): boolean {
  return (
    path === cookiePath ||
    (path.startsWith(cookiePath) && (cookiePath.endsWith('/') || path[cookiePath.length] === '/'))
  );
}

/** The folder of the URL that set the cookie. */
function defaultPath(path: string): string {
  const end = path.lastIndexOf('/');
  return end <= 0 ? '/' : path.slice(0, end);
}

function parseHttpUrl(url: string): URL | undefined {
  if (!URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : undefined;
}

/**
 * The cookies of one environment, in memory. It follows RFC 6265bis for a client with no pages: every request is one the
 * user made, so `SameSite` matters only after a redirect from another site. `Secure` cookies need `https`, also on this
 * machine. Cookies ignore the port, as everywhere.
 */
export class CookieJar {
  private readonly cookies = new Map<string, StoredCookie>();
  private sequence = 0;

  constructor(private readonly publicSuffixOf: PublicSuffixLookup) {}

  /** Keeps what a reply's `Set-Cookie` headers may set, and ignores the rest. */
  store(headers: readonly string[], url: string, now: number): void {
    const from = parseHttpUrl(url);
    if (!from) return;
    this.dropExpired(now);
    for (const header of headers) {
      const parsed = parseSetCookie(header, now);
      const cookie = parsed && this.accept(parsed, from, now);
      if (!cookie) continue;
      const existing = this.cookies.get(cookie.id);
      if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) {
        this.cookies.delete(cookie.id);
        continue;
      }
      this.cookies.set(cookie.id, { ...cookie, sequence: existing?.sequence ?? this.sequence++ });
      this.makeRoom(cookie.domain);
    }
  }

  /** The `Cookie` header for a request, or `undefined` without one. */
  headerFor({ url, method, redirectedFrom = [], now }: CookieRequest): string | undefined {
    const to = parseHttpUrl(url);
    if (!to) return undefined;
    this.dropExpired(now);
    const isCrossSite = redirectedFrom.some(from => this.siteOf(from) !== this.siteOf(url));
    const isSafe = SAFE_METHODS.has(method.toUpperCase());
    const matching = [...this.cookies.values()]
      .filter(cookie => {
        const isForHost = cookie.isHostOnly
          ? to.hostname === cookie.domain
          : domainMatches(to.hostname, cookie.domain);
        if (!isForHost || !pathMatches(to.pathname, cookie.path)) return false;
        if (cookie.isSecure && to.protocol !== 'https:') return false;
        return !isCrossSite || cookie.sameSite === 'none' || (cookie.sameSite === 'lax' && isSafe);
      })
      .sort((a, b) => b.path.length - a.path.length || a.sequence - b.sequence);
    return matching.length === 0
      ? undefined
      : matching.map(({ name, value }) => `${name}=${value}`).join('; ');
  }

  list(now: number): CookieSummary[] {
    this.dropExpired(now);
    return [...this.cookies.values()].map(({ value: _value, sequence: _sequence, ...summary }) => ({
      ...summary
    }));
  }

  /** One cookie's value, for the user who asked to see it. */
  reveal(id: string): string | undefined {
    return this.cookies.get(id)?.value;
  }

  remove(id: string): void {
    this.cookies.delete(id);
  }

  clear(): void {
    this.cookies.clear();
  }

  private accept(
    parsed: ParsedSetCookie,
    from: URL,
    now: number
  ): Omit<StoredCookie, 'sequence'> | undefined {
    const host = from.hostname;
    const isSecureOrigin = from.protocol === 'https:';
    let domain = host;
    let isHostOnly = true;
    if (parsed.domain !== undefined) {
      const asked = canonicalHost(parsed.domain);
      if (asked === undefined || !domainMatches(host, asked)) return undefined;
      const isShared = !isIpAddress(asked) && this.publicSuffixOf(asked) !== asked;
      // A public suffix may only set a cookie for itself.
      if (!isShared && asked !== host) return undefined;
      domain = asked;
      isHostOnly = !isShared;
    }
    const path = parsed.path ?? defaultPath(from.pathname);

    if (parsed.isSecure && !isSecureOrigin) return undefined;
    if (parsed.sameSite === 'none' && !parsed.isSecure) return undefined;
    const prefix = parsed.name.toLowerCase();
    if (prefix.startsWith('__secure-') && !parsed.isSecure) return undefined;
    if (
      prefix.startsWith('__host-') &&
      !(parsed.isSecure && parsed.domain === undefined && parsed.path === '/')
    ) {
      return undefined;
    }
    if (!isSecureOrigin && this.hidesSecureCookie(parsed.name, domain, path)) return undefined;

    return {
      id: JSON.stringify([domain, isHostOnly, path, parsed.name]),
      name: parsed.name,
      value: parsed.value,
      domain,
      path,
      isHostOnly,
      isSecure: parsed.isSecure,
      isHttpOnly: parsed.isHttpOnly,
      sameSite: parsed.sameSite,
      expiresAt:
        parsed.expiresAt === undefined ? undefined : Math.min(parsed.expiresAt, now + MAX_AGE_MS)
    };
  }

  /** Whether a cookie set over plain `http` would replace or stand before one that `https` protects. */
  private hidesSecureCookie(name: string, domain: string, path: string): boolean {
    return [...this.cookies.values()].some(
      cookie =>
        cookie.isSecure &&
        cookie.name === name &&
        (domainMatches(cookie.domain, domain) || domainMatches(domain, cookie.domain)) &&
        pathMatches(path, cookie.path)
    );
  }

  /** Scheme and registrable domain, which is what "same site" compares. */
  private siteOf(url: string): string | undefined {
    const parsed = parseHttpUrl(url);
    return (
      parsed && `${parsed.protocol}//${registrableDomain(parsed.hostname, this.publicSuffixOf)}`
    );
  }

  private dropExpired(now: number): void {
    for (const [id, { expiresAt }] of this.cookies) {
      if (expiresAt !== undefined && expiresAt <= now) this.cookies.delete(id);
    }
  }

  /**
   * Drops the oldest cookie over a limit, a `Secure` one only when there is no other. A cookie set over `http` is never
   * `Secure`, so at worst it makes room itself: `http` cannot push out what `https` protects.
   */
  private makeRoom(domain: string): void {
    const evictOne = (cookies: StoredCookie[], limit: number): void => {
      if (cookies.length <= limit) return;
      const unprotected = cookies.filter(cookie => !cookie.isSecure);
      const candidates = unprotected.length > 0 ? unprotected : cookies;
      const oldest = candidates.reduce((a, b) => (a.sequence < b.sequence ? a : b));
      this.cookies.delete(oldest.id);
    };
    evictOne(
      [...this.cookies.values()].filter(cookie => cookie.domain === domain),
      MAX_COOKIES_PER_DOMAIN
    );
    evictOne([...this.cookies.values()], MAX_COOKIES);
  }
}
