import { describe, expect, it } from 'vitest';
import { CookieJar } from './cookieJar';
import { canonicalHost, parsePublicSuffixList, registrableDomain } from './publicSuffix';
import { parseCookieDate } from './setCookie';

const publicSuffixOf = parsePublicSuffixList(`
// ===BEGIN ICANN DOMAINS===
com
uk
co.uk
*.ck
!www.ck
公司.cn
// ===BEGIN PRIVATE DOMAINS===
pages.example.com  // comment
`);
const NOW = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;

describe('public suffixes', () => {
  it.each([
    ['a.b.shop.co.uk', 'shop.co.uk'],
    ['co.uk', 'co.uk'],
    ['a.b.c.ck', 'b.c.ck'],
    ['x.www.ck', 'www.ck'],
    ['me.pages.example.com', 'me.pages.example.com'],
    ['a.b.unlisted', 'b.unlisted'],
    ['a.shop.xn--55qx5d.cn', 'shop.xn--55qx5d.cn'],
    ['a.b.shop.co.uk.', 'shop.co.uk.'],
    ['co.uk.', 'co.uk.'],
    ['a..com', 'a..com'],
    ['.', '.'],
    ['10.0.0.1', '10.0.0.1'],
    ['[::1]', '[::1]']
  ])('%s belongs to %s', (host, expected) => {
    expect(registrableDomain(host, publicSuffixOf)).toBe(expected);
  });

  it('writes hosts as URLs do', () => {
    expect(canonicalHost('BÜCHER.com')).toBe('xn--bcher-kva.com');
    for (const host of ['', 'a/b', 'a:1', 'u@a', 'a b'])
      expect(canonicalHost(host)).toBeUndefined();
  });
});

describe('cookie dates', () => {
  it.each([
    ['Wed, 21 Oct 2026 07:28:00 GMT', Date.UTC(2026, 9, 21, 7, 28)],
    ['Wednesday, 21-Oct-26 07:28:00 GMT', Date.UTC(2026, 9, 21, 7, 28)],
    ['Wed Oct  1 07:28:00 1997', Date.UTC(1997, 9, 1, 7, 28)],
    ['31 Feb 2026 00:00:00', undefined],
    ['21 Oct 2026', undefined],
    ['21 Oct 2026 24:00:00', undefined]
  ])('reads %s', (text, expected) => {
    expect(parseCookieDate(text)).toBe(expected);
  });
});

/** The names sent to `to` after `from` set `headers`. */
function sent(
  headers: string[],
  from: string,
  to: string,
  request: { method?: string; redirectedFrom?: string[]; now?: number } = {}
): string | undefined {
  const jar = new CookieJar(publicSuffixOf);
  jar.store(headers, from, NOW);
  return jar.headerFor({ url: to, method: 'GET', now: NOW, ...request });
}

describe('cookies', () => {
  it('go back to the host that set them, and below it only with a domain', () => {
    const from = 'https://shop.com/';
    expect(sent(['a=1'], from, 'https://shop.com:8443/x')).toBe('a=1');
    expect(sent(['a=1'], from, 'https://api.shop.com/')).toBeUndefined();
    expect(sent(['a=1; Domain=.Shop.com'], from, 'https://api.shop.com/')).toBe('a=1');
    expect(sent(['a=1; Domain=shop.com'], from, 'https://notshop.com/')).toBeUndefined();
  });

  it('cannot be set for another site or a whole public suffix', () => {
    expect(
      sent(['a=1; Domain=evil.com'], 'https://shop.com/', 'https://evil.com/')
    ).toBeUndefined();
    expect(sent(['a=1; Domain=co.uk'], 'https://a.co.uk/', 'https://b.co.uk/')).toBeUndefined();
    const page = 'https://me.pages.example.com/';
    const other = 'https://you.pages.example.com/';
    expect(sent(['a=1; Domain=pages.example.com'], page, other)).toBeUndefined();
    expect(sent(['a=1; Domain=0.0.1'], 'http://10.0.0.1/', 'http://10.0.0.1/')).toBeUndefined();
    expect(sent(['a=1; Domain=localhost'], 'http://localhost/', 'http://localhost/')).toBe('a=1');
  });

  it('treat a name that ends in a dot like any other', () => {
    for (const domain of ['com.', 'pages.example.com.']) {
      const [from, to] = [`https://a.${domain}/`, `https://b.${domain}/`];
      expect(sent([`a=1; Domain=${domain}`], from, to)).toBeUndefined();
      expect(sent(['a=1; SameSite=Strict'], to, to, { redirectedFrom: [from] })).toBeUndefined();
    }
    expect(sent(['a=1; Domain=shop.com.'], 'https://shop.com./', 'https://x.shop.com./')).toBe(
      'a=1'
    );
  });

  it('follow the path', () => {
    const from = 'https://shop.com/a/b?c=/d/e';
    expect(sent(['x=1'], from, 'https://shop.com/a/z')).toBe('x=1');
    expect(sent(['x=1'], from, 'https://shop.com/ab')).toBeUndefined();
    expect(sent(['x=1; Path=/', 'y=2'], from, 'https://shop.com/a/b')).toBe('y=2; x=1');
  });

  it('keep Secure ones on https, and out of reach of http', () => {
    expect(sent(['a=1; Secure'], 'https://shop.com/', 'http://shop.com/')).toBeUndefined();
    expect(sent(['a=1; Secure'], 'http://shop.com/', 'https://shop.com/')).toBeUndefined();
    expect(sent(['a=1; Secure'], 'http://localhost/', 'https://localhost/')).toBeUndefined();
    const jar = new CookieJar(publicSuffixOf);
    jar.store(['sid=good; Secure'], 'https://shop.com/', NOW);
    jar.store(['sid=evil', 'sid=evil; Path=/login'], 'http://shop.com/', NOW);
    jar.store(['sid=evil; Domain=shop.com'], 'http://api.shop.com/', NOW);
    expect(jar.headerFor({ url: 'https://shop.com/login', method: 'GET', now: NOW })).toBe(
      'sid=good'
    );
  });

  it('check the name prefixes', () => {
    const from = 'https://shop.com/';
    expect(sent(['__Secure-a=1'], from, from)).toBeUndefined();
    expect(sent(['__host-a=1; Secure; Path=/; Domain=shop.com'], from, from)).toBeUndefined();
    expect(sent(['__Host-a=1; Secure; Path=/'], from, from)).toBe('__Host-a=1');
  });

  it('apply SameSite after a redirect from another site', () => {
    const shop = 'https://shop.com/';
    const headers = [
      's=1; SameSite=Strict',
      'l=1',
      'n=1; SameSite=None; Secure',
      'x=1; SameSite=None'
    ];
    expect(sent(headers, shop, shop)).toBe('s=1; l=1; n=1');
    expect(sent(headers, shop, shop, { redirectedFrom: ['https://api.shop.com/'] })).toBe(
      's=1; l=1; n=1'
    );
    const cross = { redirectedFrom: ['https://evil.com/', shop] };
    expect(sent(headers, shop, shop, cross)).toBe('l=1; n=1');
    expect(sent(headers, shop, shop, { ...cross, method: 'POST' })).toBe('n=1');
  });

  it('expire, with Max-Age before Expires and 400 days at most', () => {
    const shop = 'https://shop.com/';
    const past = 'Expires=Wed, 21 Oct 2020 07:28:00 GMT';
    const at = (now: number) => sent([`a=1; ${past}; Max-Age=60`], shop, shop, { now });
    expect([at(NOW + 59_000), at(NOW + 60_000)]).toEqual(['a=1', undefined]);
    expect(
      sent(['a=1; Max-Age=99999999999'], shop, shop, { now: NOW + 401 * DAY })
    ).toBeUndefined();
    const jar = new CookieJar(publicSuffixOf);
    jar.store(['a=1', `a=; ${past}`], shop, NOW);
    expect(jar.list(NOW)).toEqual([]);
  });

  it('ignore what is malformed or too large', () => {
    const shop = 'https://shop.com/';
    const bad = ['', 'a', '=1', 'a=1\nb', 'a=☃', `a=${'x'.repeat(5000)}`];
    expect(sent(bad, shop, shop)).toBeUndefined();
    expect(sent(['a=b=c; Max-Age=x; Path=nope'], shop, shop)).toBe('a=b=c');
  });

  it('ignore an empty Domain, which does not undo the one before it', () => {
    const shop = 'https://shop.com/';
    for (const empty of ['Domain=', 'Domain=.', 'Domain']) {
      const attributes = `Domain=shop.com; ${empty}; Path=/; Secure`;
      expect(sent([`__Host-a=1; ${attributes}`], shop, shop)).toBeUndefined();
      expect(sent([`a=1; ${attributes}`], shop, 'https://api.shop.com/')).toBe('a=1');
      expect(sent([`a=1; ${empty}`], shop, 'https://api.shop.com/')).toBeUndefined();
    }
  });

  it('list no values, and give one on request', () => {
    const jar = new CookieJar(publicSuffixOf);
    jar.store(['a=hidden; HttpOnly'], 'https://shop.com/', NOW);
    const [summary] = jar.list(NOW);
    expect(JSON.stringify(summary)).not.toContain('hidden');
    expect(summary).toMatchObject({ name: 'a', domain: 'shop.com', isHttpOnly: true });
    expect(jar.reveal(summary.id)).toBe('hidden');
    jar.remove(summary.id);
    expect(jar.reveal(summary.id)).toBeUndefined();
  });

  it('make room by dropping the oldest', () => {
    const jar = new CookieJar(publicSuffixOf);
    jar.store(
      Array.from({ length: 60 }, (_, index) => `c${index}=1`),
      'https://shop.com/',
      NOW
    );
    expect(jar.list(NOW).map(cookie => cookie.name)).toEqual(
      Array.from({ length: 50 }, (_, index) => `c${index + 10}`)
    );
    jar.clear();
    expect(jar.list(NOW)).toEqual([]);
  });

  it('never lose a Secure one to make room for one that http set', () => {
    const many = (count: number, attributes = '') =>
      Array.from({ length: count }, (_, index) => `c${index}=1${attributes}`);
    const names = (jar: CookieJar, domain: string) =>
      jar
        .list(NOW)
        .filter(cookie => cookie.domain === domain)
        .map(cookie => cookie.name);

    const jar = new CookieJar(publicSuffixOf);
    jar.store(['sid=good; Secure'], 'https://shop.com/', NOW);
    jar.store([...many(60), 'sid=evil'], 'http://shop.com/', NOW);
    expect(names(jar, 'shop.com')).toHaveLength(50);
    for (let site = 0; site < 70; site++) jar.store(many(50), `http://s${site}.com/`, NOW);
    expect(jar.list(NOW)).toHaveLength(3000);
    expect(jar.headerFor({ url: 'https://shop.com/', method: 'GET', now: NOW })).toBe('sid=good');

    const full = new CookieJar(publicSuffixOf);
    full.store(many(50, '; Secure'), 'https://shop.com/', NOW);
    full.store(['late=1'], 'http://shop.com/', NOW);
    expect(names(full, 'shop.com')).toEqual(many(50).map(cookie => cookie.slice(0, -2)));
    full.store(['new=1; Secure'], 'https://shop.com/', NOW);
    expect(names(full, 'shop.com')).toHaveLength(50);
    expect(names(full, 'shop.com')).toContain('new');
  });
});
