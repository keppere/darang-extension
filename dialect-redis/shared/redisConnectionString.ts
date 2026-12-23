import type { ParsedConnectionInfo } from '@host/shared/dialects/core';
import type { RedisOptions } from './redisConfig';
import { DEFAULT_REDIS_PORT, DEFAULT_SENTINEL_PORT } from './redisNodes';

const REDIS_URI_SCHEME = /^(redis|rediss|redis\+sentinel|rediss\+sentinel):\/\//i;

function mapRedisSslMode(
  raw: string | null
): 'disable' | 'require' | 'verify-ca' | 'verify-full' | undefined {
  if (!raw) return undefined;
  switch (raw.trim().toLowerCase()) {
    case 'disable':
    case 'disabled':
    case 'off':
    case 'false':
      return 'disable';
    case 'require':
    case 'required':
      return 'require';
    case 'verify-ca':
    case 'verify_ca':
      return 'verify-ca';
    case 'verify-full':
    case 'verify_full':
    case 'verify-identity':
    case 'verify_identity':
      return 'verify-full';
    default:
      return undefined;
  }
}

function queryParam(url: URL, ...keys: string[]): string | undefined {
  const lower = new Set(keys.map(k => k.toLowerCase()));
  for (const [k, v] of url.searchParams.entries()) {
    if (lower.has(k.toLowerCase()) && v.trim() !== '') return v.trim();
  }
  return undefined;
}

function normalizeDbSegment(segment: string | undefined): string | undefined {
  if (!segment) return undefined;
  const trimmed = segment.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) return `db${trimmed}`;
  if (/^db\d+$/i.test(trimmed)) return trimmed.toLowerCase();
  return undefined;
}

/**
 * Parses `redis://`, `rediss://`, `redis+sentinel://` and `rediss+sentinel://` URIs.
 *
 * - `rediss://` and `rediss+sentinel://` default to `sslMode: 'verify-full'` (certificate and
 *   hostname verification on by default) unless `?sslmode=` explicitly overrides it.
 * - `redis://:secret@host:6379/0` (empty ACL username, password only) places the password in
 *   `ParsedConnectionInfo.password`, which lands directly in the sealed `password` field.
 * - `redis+sentinel://[user:pass@]host1:26379[,host2:26379]/masterName[/db]` extracts the first
 *   host/port (default 26379) as Host and Port, the other seeds and the master name into `redisOptions`
 *   (Sentinel mode), credentials (the data nodes' login), and the optional trailing database index.
 */
export function parseRedisUri(raw: string): ParsedConnectionInfo | null {
  const trimmed = raw.trim();
  const schemeMatch = trimmed.match(REDIS_URI_SCHEME);
  if (!schemeMatch) return null;

  const scheme = schemeMatch[1].toLowerCase();
  const isSentinel = scheme.endsWith('+sentinel');
  const isTlsScheme = scheme.startsWith('rediss');

  // For comma-separated sentinel seed lists (`host1:26379,host2:26379`), parse the first seed so
  // WHATWG `URL` succeeds cleanly while preserving userinfo, path and query parameters.
  let rest = trimmed.slice(schemeMatch[0].length);
  let otherSeeds: string[] = [];
  if (isSentinel) {
    const slashIdx = rest.indexOf('/');
    const qIdx = rest.indexOf('?');
    const authorityEnd =
      slashIdx === -1
        ? qIdx === -1
          ? rest.length
          : qIdx
        : qIdx === -1
          ? slashIdx
          : Math.min(slashIdx, qIdx);
    const authority = rest.slice(0, authorityEnd);
    const atIdx = authority.lastIndexOf('@');
    const userinfo = atIdx === -1 ? '' : authority.slice(0, atIdx + 1);
    const hostsPart = atIdx === -1 ? authority : authority.slice(atIdx + 1);
    const [firstHost = '', ...others] = hostsPart.split(',').map(h => h.trim());
    otherSeeds = others.filter(Boolean);
    rest = `${userinfo}${firstHost}${rest.slice(authorityEnd)}`;
  }

  let url: URL;
  try {
    url = new URL(`http://${rest}`);
  } catch {
    return null;
  }

  if (!url.hostname) return null;

  const info: ParsedConnectionInfo = {
    dialect: 'redis',
    host: url.hostname,
    port: url.port
      ? Number.parseInt(url.port, 10)
      : isSentinel
        ? DEFAULT_SENTINEL_PORT
        : DEFAULT_REDIS_PORT
  };

  if (url.username) info.user = decodeURIComponent(url.username);
  if (url.password) info.password = decodeURIComponent(url.password);

  const segments = url.pathname
    .split('/')
    .map(s => decodeURIComponent(s).trim())
    .filter(Boolean);
  if (isSentinel) {
    // `/masterName/0` or `/0`
    const dbFromPath =
      segments.length >= 2 ? normalizeDbSegment(segments[1]) : normalizeDbSegment(segments[0]);
    const dbFromQuery = normalizeDbSegment(queryParam(url, 'db', 'database'));
    const db = dbFromPath ?? dbFromQuery;
    if (db) info.database = db;
    const masterName = segments.length >= 2 || !dbFromPath ? segments[0] : undefined;
    const redisOptions: RedisOptions = { mode: 'sentinel' };
    if (masterName) redisOptions.sentinelMasterName = masterName;
    if (otherSeeds.length) redisOptions.sentinelNodes = otherSeeds.join(', ');
    info.redisOptions = redisOptions;
  } else {
    const db =
      normalizeDbSegment(segments[0]) ?? normalizeDbSegment(queryParam(url, 'db', 'database'));
    if (db) info.database = db;
  }

  const caCertPath = queryParam(url, 'sslrootcert', 'ssl-ca', 'ssl_ca', 'ca');
  const clientCertPath = queryParam(url, 'sslcert', 'ssl-cert', 'ssl_cert', 'cert');
  const clientKeyPath = queryParam(url, 'sslkey', 'ssl-key', 'ssl_key', 'key');
  if (caCertPath) info.caCertPath = caCertPath;
  if (clientCertPath) info.clientCertPath = clientCertPath;
  if (clientKeyPath) info.clientKeyPath = clientKeyPath;

  const explicitMode = mapRedisSslMode(queryParam(url, 'sslmode', 'ssl-mode', 'ssl_mode') ?? null);
  const sslFlag = queryParam(url, 'ssl', 'tls')?.toLowerCase();
  const wantsTls = isTlsScheme || sslFlag === 'true' || sslFlag === '1';

  if (explicitMode) {
    info.sslMode = explicitMode;
  } else if (wantsTls) {
    // TLS verification is on by default for rediss:// and ?tls=true / ?ssl=true.
    info.sslMode = 'verify-full';
  } else if (caCertPath) {
    info.sslMode = 'verify-ca';
  } else {
    info.sslMode = 'disable';
  }
  info.ssl = info.sslMode !== 'disable';

  const timeoutRaw = queryParam(url, 'connect_timeout', 'connectTimeout');
  if (timeoutRaw && /^\d+$/.test(timeoutRaw)) {
    const seconds = Number.parseInt(timeoutRaw, 10);
    if (seconds > 0) info.connectTimeoutSec = seconds;
  }

  return info;
}
