import type { ConnectionConfig } from '@shared/types/connection.types';
import type { NetworkAddressing } from '@host/shared/dialects/connection';
import { cleanObject } from '@shared/utils/cleanObject';
import { readMongoOptions, writeMongoOptions } from './mongoUriOptions';

export const DEFAULT_MONGO_PORT = 27017;

/** One server, several to try (a replica set's members or a cluster's routers), or a DNS name that lists them (SRV). */
export type MongoServers = 'one' | 'several' | 'srv';

/** Sign-in methods the adapter speaks. `default` lets the server choose between the SCRAM ones. */
export const MONGO_AUTH_MECHANISMS = [
  'default',
  'SCRAM-SHA-256',
  'SCRAM-SHA-1',
  'MONGODB-X509',
  'PLAIN'
] as const;
export type MongoAuthMechanism = (typeof MONGO_AUTH_MECHANISMS)[number];

/** Known to MongoDB but refused here, with the name people know them by. */
export const UNSUPPORTED_MONGO_AUTH: Readonly<Record<string, string>> = {
  GSSAPI: 'Kerberos (GSSAPI)',
  'MONGODB-AWS': 'AWS IAM',
  'MONGODB-OIDC': 'OpenID Connect (OIDC)'
};

/**
 * MongoDB settings beyond host, login and TLS. The whole object is sealed with the rest of the connection, so
 * `tlsKeyPassphrase` is a credential like `password`.
 */
export interface MongoOptions {
  /** Absent means one server. */
  servers?: 'several' | 'srv';
  /** `several`: the servers besides Host and Port, as `host:port` separated by commas, spaces or lines. */
  seeds?: string;
  /** Absent means `default`. A pasted URI may name an unsupported one, which the form and the adapter refuse. */
  authMechanism?: string;
  /** The database the user is defined in. Absent: `admin`, or what the SRV name's TXT record says. */
  authSource?: string;
  /** Allowed connection options, as in a URI's query (`replicaSet=rs0&w=majority`). */
  uriOptions?: string;
  /** Passphrase of the client certificate's private key. */
  tlsKeyPassphrase?: string;
  /** When true, only reads are allowed on this connection. */
  readOnly?: boolean;
  /** Unless false, dangerous commands (`mongoGuard.ts`) ask first. */
  confirmDangerous?: boolean;
  /** Form only, never saved: names of the options a pasted URI had and this connection leaves out. */
  ignoredUriOptions?: string[];
}

declare module '@shared/types/connection.types' {
  interface ConnectionConfig {
    /** MongoDB only: servers, sign-in method, connection options and the read-only switch. */
    mongoOptions?: MongoOptions;
  }
}

declare module '@host/shared/dialects/core' {
  interface ParsedConnectionInfo {
    /** MongoDB only: what a `mongodb://` or `mongodb+srv://` URI says beyond host and login. */
    mongoOptions?: MongoOptions;
  }
}

type WithMongoOptions = Pick<ConnectionConfig, 'mongoOptions'>;

export function mongoServers(config: Partial<WithMongoOptions>): MongoServers {
  return config.mongoOptions?.servers ?? 'one';
}

export function mongoAddressing(config: Partial<WithMongoOptions>): NetworkAddressing {
  const servers = mongoServers(config);
  if (servers === 'srv') return 'lookup';
  return servers === 'several' ? 'hosts' : 'host';
}

export function mongoAuthMechanism(config: Partial<WithMongoOptions>): string {
  return config.mongoOptions?.authMechanism ?? 'default';
}

/** Whether dangerous commands ask first on this connection; they do unless it was switched off. */
export function asksBeforeDangerous(config?: Partial<WithMongoOptions>): boolean {
  return config?.mongoOptions?.confirmDangerous !== false;
}

export function isMongoReadOnly(config?: Partial<WithMongoOptions>): boolean {
  return config?.mongoOptions?.readOnly === true;
}

export interface MongoNode {
  readonly host: string;
  readonly port: number;
}

const NODE = /^(?:\[([0-9a-f:.]+)\]|([^\s:,/\\%@[\]]+))(?::(\d{1,5}))?$/i;

/** `host`, `host:port` or `[ipv6]:port`. Throws on anything else, a socket path included. */
export function parseMongoNode(text: string): MongoNode {
  const match = NODE.exec(text.trim());
  const port = match?.[3] ? Number(match[3]) : DEFAULT_MONGO_PORT;
  if (!match || port < 1 || port > 65535) {
    throw new Error(`"${text.trim()}" is not a server. Write it as host:port.`);
  }
  return { host: match[1] ?? match[2], port };
}

/** The servers in a list separated by commas, spaces or lines. Throws on the first one that is not a `host:port`. */
export function parseMongoNodeList(text: string | undefined): MongoNode[] {
  return (text ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(parseMongoNode);
}

export function formatMongoNode({ host, port }: MongoNode): string {
  return `${host.includes(':') ? `[${host}]` : host}:${port}`;
}

/** The host without the brackets of an IPv6 address, `127.0.0.1` when empty. */
export function mongoHost(config: Partial<Pick<ConnectionConfig, 'host'>>): string {
  return config.host?.trim().replace(/^\[(.*)\]$/, '$1') || '127.0.0.1';
}

/** Host and Port, then the other servers of the `several` mode, each once. */
export function mongoSeeds(
  config: Partial<Pick<ConnectionConfig, 'host' | 'port' | 'mongoOptions'>>
): MongoNode[] {
  const first = { host: mongoHost(config), port: config.port || DEFAULT_MONGO_PORT };
  if (mongoServers(config) !== 'several') return [first];
  const all = [first, ...parseMongoNodeList(config.mongoOptions?.seeds)];
  return [...new Map(all.map(node => [formatMongoNode(node), node])).values()];
}

/** The `mongoOptions` to save for a draft: only what its mode uses, trimmed, with refused connection options left out. */
export function sanitizeMongoNetworkOptions(
  draft: Partial<ConnectionConfig>
): Partial<ConnectionConfig> {
  const options = draft.mongoOptions;
  if (!options) return { mongoOptions: undefined };
  const servers = mongoServers(draft);
  const mechanism = mongoAuthMechanism(draft);
  return {
    mongoOptions: cleanObject<MongoOptions>({
      servers: servers === 'one' ? undefined : servers,
      seeds: servers === 'several' ? options.seeds?.trim() : undefined,
      authMechanism: mechanism === 'default' ? undefined : mechanism,
      authSource: mechanism === 'MONGODB-X509' ? undefined : options.authSource?.trim(),
      uriOptions: writeMongoOptions(readMongoOptions(options.uriOptions).options),
      // A passphrase is kept exactly as typed.
      tlsKeyPassphrase: options.tlsKeyPassphrase,
      readOnly: options.readOnly === true ? true : undefined,
      confirmDangerous: options.confirmDangerous === false ? false : undefined
    })
  };
}

/**
 * What pasting a URI into an open form must not lose: a URI says nothing about the switches or the key's passphrase.
 */
export function keepOwnMongoOptions(
  carried: Partial<WithMongoOptions>,
  pasted: Partial<WithMongoOptions>
): Partial<WithMongoOptions> {
  const { readOnly, confirmDangerous, tlsKeyPassphrase } = carried.mongoOptions ?? {};
  return {
    mongoOptions: {
      ...pasted.mongoOptions,
      ...(readOnly ? { readOnly } : {}),
      ...(confirmDangerous === false ? { confirmDangerous } : {}),
      ...(tlsKeyPassphrase ? { tlsKeyPassphrase } : {})
    }
  };
}
