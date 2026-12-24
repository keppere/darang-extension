import type { ConnectionConfig } from '@shared/types/connection.types';
import type { ParsedConnectionInfo } from '@host/shared/dialects/core';
import {
  DEFAULT_MONGO_PORT,
  checkedMongoHost,
  formatMongoNode,
  MONGO_AUTH_MECHANISMS,
  mongoAuthMechanism,
  mongoSeeds,
  mongoServers,
  parseMongoNode,
  UNSUPPORTED_MONGO_AUTH,
  type MongoNode,
  type MongoOptions
} from './mongoConfig';
import { readMongoOptions, writeMongoOptions } from './mongoUriOptions';

/** `mongosh "mongodb://…" --username app`, as the server's documentation shows it. */
const SHELL_COMMAND = /^mongo(?:sh)?\s+(?:"([^"]*)"|'([^']*)'|(\S+))/i;

const MONGO_URI = /^mongodb(\+srv)?:\/\/([^/?#]*)(?:\/([^?#]*))?(?:\?([^#]*))?(#.*)?/is;

/** Mechanisms whose users live outside MongoDB, so the URI's database is never where they are defined. */
const EXTERNAL_AUTH: ReadonlySet<string> = new Set([
  'MONGODB-X509',
  'PLAIN',
  'GSSAPI',
  'MONGODB-AWS',
  'MONGODB-OIDC'
]);

/**
 * An `@` after the hosts means a login that was cut short: its password holds a character that ends the hosts. An `@` in
 * an option's value (`appName=a@b`) is fine.
 */
function hasCutLogin(path: string, query: string, fragment: string): boolean {
  return path.includes('@') || /^[^=]*@/.test(query) || fragment.includes('@');
}

/** Percent-decoded, or as written when it is not valid (a password with a bare `%`). */
function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** TLS that takes any certificate, which is the form's "Require". */
function skipsCertificateChecks([name, value]: readonly [string, string]): boolean {
  const isOption = ['tlsallowinvalidcertificates', 'tlsinsecure'].includes(
    name.trim().toLowerCase()
  );
  return isOption && value.trim().toLowerCase() === 'true';
}

/** Takes the options that fill the form's own fields out of `params`, matching names without case. */
function takeFormOptions(params: URLSearchParams) {
  const taken = new Map<string, string>();
  const rest: [string, string][] = [];
  const formNames = new Set(['authsource', 'authmechanism', 'tls', 'ssl', 'connecttimeoutms']);
  for (const [name, value] of params) {
    const key = name.trim().toLowerCase();
    if (!formNames.has(key)) rest.push([name, value]);
    else if (value.trim() && !taken.has(key)) taken.set(key, value.trim());
  }
  return { taken, rest };
}

function readMechanism(raw: string | undefined): { mechanism?: string; ignored?: string } {
  if (!raw) return {};
  const name = raw.toUpperCase();
  if (name === 'DEFAULT') return {};
  const known = MONGO_AUTH_MECHANISMS.some(m => m === name) || name in UNSUPPORTED_MONGO_AUTH;
  // An unsupported method stays named, so the form and the adapter refuse it instead of trying a password.
  return known ? { mechanism: name } : { ignored: 'authMechanism' };
}

function readHosts(text: string, isSrv: boolean): MongoNode[] | null {
  try {
    const nodes = text.split(',').map(parseMongoNode);
    return isSrv && nodes.length !== 1 ? null : nodes;
  } catch {
    return null;
  }
}

/**
 * Parses `mongodb://` and `mongodb+srv://` URIs into the form's fields. The password goes to the sealed `password`
 * field. TLS follows the URI, is on for an SRV name that does not say, and checks certificates unless the URI turns
 * that off. What the connection leaves out is named in `mongoOptions.ignoredUriOptions`. A URI that says nothing about
 * TLS leaves the form's own setting alone. One that cannot be read comes back with its `problem` only.
 */
export function parseMongoUri(raw: string): ParsedConnectionInfo | null {
  const text = raw.trim();
  const [, ...quoted] = SHELL_COMMAND.exec(text) ?? [];
  const match = MONGO_URI.exec(quoted.find(uri => uri !== undefined) ?? text);
  if (!match) return null;
  const [, srv, authority, path = '', query = '', fragment = ''] = match;
  if (!authority) return null;
  const isSrv = !!srv;
  if (hasCutLogin(path, query, fragment)) {
    return {
      dialect: 'mongodb',
      problem:
        'The password seems to hold a "/", "?" or "#". Write it percent-encoded: %2F, %3F or %23.'
    };
  }

  // The last `@`: people paste passwords that hold an unescaped one.
  const at = authority.lastIndexOf('@');
  const nodes = readHosts(authority.slice(at + 1), isSrv);
  if (!nodes) {
    return {
      dialect: 'mongodb',
      problem: isSrv
        ? 'A mongodb+srv:// URI names one DNS name, without a port.'
        : 'The servers of this URI are not written as host:port.'
    };
  }
  const [first, ...others] = nodes;

  const { taken, rest } = takeFormOptions(new URLSearchParams(query));
  const tls = taken.get('tls') ?? taken.get('ssl');
  const isTlsOn = tls ? tls.toLowerCase() === 'true' : isSrv;
  const isUnchecked = isTlsOn && rest.some(skipsCertificateChecks);
  const { options, ignored } = readMongoOptions(
    isUnchecked ? rest.filter(option => !skipsCertificateChecks(option)) : rest
  );
  const { mechanism, ignored: ignoredMechanism } = readMechanism(taken.get('authmechanism'));
  if (ignoredMechanism) ignored.push(ignoredMechanism);

  const info: ParsedConnectionInfo = {
    dialect: 'mongodb',
    host: first.host,
    port: isSrv ? 0 : first.port
  };
  if (at > 0) {
    const [user, ...password] = authority.slice(0, at).split(':');
    info.user = decode(user);
    if (password.length > 0) info.password = decode(password.join(':'));
  }
  const database = decode(path).trim();
  if (database) info.database = database;

  if (tls || isSrv) {
    info.ssl = isTlsOn;
    const securedMode = isUnchecked ? 'require' : 'verify-full';
    info.sslMode = isTlsOn ? securedMode : 'disable';
  }

  const timeoutMs = Number(taken.get('connecttimeoutms'));
  if (timeoutMs > 0) info.connectTimeoutSec = Math.ceil(timeoutMs / 1000);

  const mongoOptions: MongoOptions = {};
  if (isSrv) mongoOptions.servers = 'srv';
  else if (others.length > 0) {
    mongoOptions.servers = 'several';
    mongoOptions.seeds = others.map(formatMongoNode).join(', ');
  }
  if (mechanism) mongoOptions.authMechanism = mechanism;
  const authSource =
    taken.get('authsource') ??
    // Without `authSource`, the URI's database is where the user is defined. An SRV name's TXT record can say otherwise.
    (info.user && !isSrv && !EXTERNAL_AUTH.has(mechanism ?? '') ? info.database : undefined);
  if (authSource && mechanism !== 'MONGODB-X509') mongoOptions.authSource = authSource;
  const uriOptions = writeMongoOptions(options);
  if (uriOptions) mongoOptions.uriOptions = uriOptions;
  if (ignored.length > 0) mongoOptions.ignoredUriOptions = ignored;
  info.mongoOptions = mongoOptions;
  return info;
}

/** The connection as a URI. Certificate files and the read-only switch have no place in one. */
export function formatMongoUri(config: Partial<ConnectionConfig>): string {
  const isSrv = mongoServers(config) === 'srv';
  const mechanism = mongoAuthMechanism(config);
  const user = config.user?.trim();
  const login = user
    ? `${encodeURIComponent(user)}${config.password ? `:${encodeURIComponent(config.password)}` : ''}@`
    : '';
  const hosts = isSrv
    ? checkedMongoHost(config)
    : mongoSeeds(config).map(formatMongoNode).join(',');
  const database = config.database?.trim();
  const tlsOn = config.sslConfig ? config.sslConfig.mode !== 'disable' : !!config.ssl;

  const query: string[] = [];
  const own = writeMongoOptions(readMongoOptions(config.mongoOptions?.uriOptions).options);
  if (own) query.push(own);
  if (mechanism !== 'default') query.push(`authMechanism=${encodeURIComponent(mechanism)}`);
  // Said even when it is the default: a reader takes the URI's database for it otherwise.
  const authSource =
    config.mongoOptions?.authSource?.trim() ||
    (login && database && !isSrv && !EXTERNAL_AUTH.has(mechanism) ? 'admin' : undefined);
  if (authSource) query.push(`authSource=${encodeURIComponent(authSource)}`);
  if (tlsOn !== isSrv) query.push(`tls=${tlsOn}`);
  if (config.connectTimeoutSec) query.push(`connectTimeoutMS=${config.connectTimeoutSec * 1000}`);

  const path = database || query.length > 0 ? `/${encodeURIComponent(database ?? '')}` : '';
  return `mongodb${isSrv ? '+srv' : ''}://${login}${hosts}${path}${query.length > 0 ? `?${query.join('&')}` : ''}`;
}

/** The picker's hint under a pasted URI. */
export function describeMongoUri({
  host,
  port,
  database
}: {
  host?: string;
  port?: number;
  database?: string;
}): string {
  const shownPort = port && port !== DEFAULT_MONGO_PORT ? `:${port}` : '';
  return `MongoDB on ${host}${shownPort}${database ? `, ${database}` : ''}`;
}
