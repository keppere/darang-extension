import { createHmac } from 'crypto';
import type { SshKnownHost } from '@ext/ssh/shared/types';
import { fingerprintOf, keyTypeOf } from './hostKeys';

// ── ~/.ssh/config ───────────────────────────────────────────────

/** A concrete `Host` alias from ~/.ssh/config, with the settings OpenSSH would use for it. */
export interface SshConfigHost {
  alias: string;
  host: string;
  port: number;
  user?: string;
  identityFile?: string;
  /** Recorded for jump-host support; the alias (or user@host[:port]) OpenSSH would jump through. */
  proxyJump?: string;
}

interface Block {
  patterns: string[];
  options: Map<string, string>;
}

/** OpenSSH `Host` pattern matching: `*` and `?` wildcards, `!` negation. */
function matchesPatterns(alias: string, patterns: string[]): boolean {
  let matched = false;
  for (const raw of patterns) {
    const negated = raw.startsWith('!');
    const pattern = negated ? raw.slice(1) : raw;
    const re = new RegExp(
      `^${pattern
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.')}$`,
      'i'
    );
    if (re.test(alias)) {
      if (negated) return false;
      matched = true;
    }
  }
  return matched;
}

const isConcrete = (pattern: string) => !/[*?!]/.test(pattern);

/**
 * The concrete hosts in an ssh_config file. Each alias gets OpenSSH's own
 * answer for every option: the first value from any block whose patterns
 * match it, in file order — so `Host *` defaults at the end fill in only what
 * nothing more specific set.
 *
 * Deliberately parse-only: `ProxyCommand`, `LocalCommand` and `Include` are
 * never run or followed, and `Match` blocks are skipped.
 */
export function parseSshConfig(text: string): SshConfigHost[] {
  const blocks: Block[] = [];
  let current: Block | null = null;
  let inMatch = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(\S+?)(?:\s*=\s*|\s+)(.+)$/);
    if (!m) continue;
    const keyword = m[1].toLowerCase();
    const value = m[2].trim().replace(/^"(.*)"$/, '$1');

    if (keyword === 'host') {
      inMatch = false;
      current = { patterns: value.split(/\s+/), options: new Map() };
      blocks.push(current);
      continue;
    }
    if (keyword === 'match') {
      inMatch = true;
      current = null;
      continue;
    }
    if (inMatch) continue;
    // Options before any Host line apply to every host.
    if (!current) {
      current = { patterns: ['*'], options: new Map() };
      blocks.push(current);
    }
    if (!current.options.has(keyword)) current.options.set(keyword, value);
  }

  const aliases = [...new Set(blocks.flatMap(b => b.patterns.filter(isConcrete)))];
  return aliases.map(alias => {
    const get = (keyword: string): string | undefined => {
      for (const block of blocks) {
        if (!matchesPatterns(alias, block.patterns)) continue;
        const value = block.options.get(keyword);
        if (value !== undefined) return value;
      }
      return undefined;
    };
    const port = Number(get('port'));
    const hostName = get('hostname');
    return {
      alias,
      host: hostName ? hostName.replace(/%h/g, alias) : alias,
      port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 22,
      user: get('user'),
      identityFile: get('identityfile'),
      proxyJump: get('proxyjump')
    };
  });
}

// ── ~/.ssh/known_hosts ──────────────────────────────────────────

export interface KnownHostsParse {
  entries: Array<Omit<SshKnownHost, 'addedAt'>>;
  /** Keys on @revoked lines — refused for every host, whatever the line's host pattern. */
  revoked: Array<Pick<SshKnownHost, 'keyType' | 'keyBase64' | 'fingerprint'>>;
  /** Hashed lines that matched none of the hosts they were checked against. */
  hashedUnmatched: number;
  /** @cert-authority / @revoked lines, wildcard patterns, malformed lines. */
  skipped: number;
}

/** `host` or `[host]:port`, as OpenSSH writes a known_hosts name. */
function parseHostName(name: string): { host: string; port: number } | null {
  const bracketed = name.match(/^\[([^\]]+)\]:(\d+)$/);
  if (bracketed) return { host: bracketed[1].toLowerCase(), port: Number(bracketed[2]) };
  if (!name || /[*?!]/.test(name)) return null;
  return { host: name.toLowerCase(), port: 22 };
}

/** OpenSSH's hashed-name check: HMAC-SHA1(salt, name) against the stored hash. */
function hashedNameMatches(field: string, host: string, port: number): boolean {
  const m = field.match(/^\|1\|([^|]+)\|([^|]+)$/);
  if (!m) return false;
  const name = port === 22 ? host : `[${host}]:${port}`;
  const mac = createHmac('sha1', Buffer.from(m[1], 'base64')).update(name).digest('base64');
  return mac === m[2];
}

/**
 * Host keys from an OpenSSH known_hosts file.
 *
 * Plain names import as written. Hashed names (`HashKnownHosts yes`) can't be
 * read back, so each is tested against `candidates` — the hosts saved in
 * Darang — the same way OpenSSH tests them when connecting. Certificate
 * authority lines are skipped (Darang has no CA trust); revocations are kept,
 * as keys to refuse for every host.
 */
export function parseKnownHosts(
  text: string,
  candidates: ReadonlyArray<{ host: string; port: number }>
): KnownHostsParse {
  const entries: KnownHostsParse['entries'] = [];
  const revoked: KnownHostsParse['revoked'] = [];
  let hashedUnmatched = 0;
  let skipped = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const fields = line.split(/\s+/);
    if (fields[0] === '@revoked' && fields.length >= 4) {
      const key = Buffer.from(fields[3], 'base64');
      const keyType = keyTypeOf(key);
      if (keyType === 'unknown') skipped++;
      else
        revoked.push({
          keyType,
          keyBase64: key.toString('base64'),
          fingerprint: fingerprintOf(key)
        });
      continue;
    }
    if (fields[0].startsWith('@') || fields.length < 3) {
      skipped++;
      continue;
    }
    const [names, , keyBase64] = fields;
    let key: Buffer;
    try {
      key = Buffer.from(keyBase64, 'base64');
    } catch {
      skipped++;
      continue;
    }
    const keyType = keyTypeOf(key);
    if (keyType === 'unknown') {
      skipped++;
      continue;
    }
    const fingerprint = fingerprintOf(key);
    const add = (host: string, port: number) =>
      entries.push({ host, port, keyType, keyBase64: key.toString('base64'), fingerprint });

    if (names.startsWith('|1|')) {
      const match = candidates.find(c => hashedNameMatches(names, c.host.toLowerCase(), c.port));
      if (match) add(match.host.toLowerCase(), match.port);
      else hashedUnmatched++;
      continue;
    }
    for (const name of names.split(',')) {
      const parsed = parseHostName(name);
      if (parsed) add(parsed.host, parsed.port);
      else skipped++;
    }
  }
  return { entries, revoked, hashedUnmatched, skipped };
}
