import * as fs from 'node:fs';
import { isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import type { MongoClient, MongoClientOptions } from 'mongodb';
import type { ConnectionConfig, SslConfig } from '@shared/types/connection.types';
import {
  checkedMongoHost,
  formatMongoNode,
  hasMongoOption,
  mongoAuthMechanism,
  mongoError,
  mongoHost,
  mongoSeeds,
  mongoServers,
  readMongoOptions,
  UNSUPPORTED_MONGO_AUTH,
  writeMongoOptions,
  type MongoUriOption
} from '@ext/dialect-mongodb/shared';

export interface MongoClientSettings {
  /** Hosts and connection options only: the login travels in `options`, so this holds no secret. */
  readonly uri: string;
  readonly options: MongoClientOptions;
}

/** Without `sslConfig`, a connection that only says `ssl: true` is still fully verified. */
function tlsMode(config: ConnectionConfig): SslConfig['mode'] {
  return config.sslConfig?.mode ?? (config.ssl ? 'verify-full' : 'disable');
}

/** Refuses what cannot work, before anything is dialled. */
function assertSupported(config: ConnectionConfig): void {
  checkedMongoHost(config);
  if (config.tunnelSocketPath && mongoServers(config) !== 'one') {
    throw mongoError(
      'MONGO_TUNNEL',
      'A tunnel leads to one server. Choose "One server" and enter the host and port of a single member.'
    );
  }
  const mechanism = mongoAuthMechanism(config);
  if (Object.hasOwn(UNSUPPORTED_MONGO_AUTH, mechanism)) {
    throw mongoError(
      'MONGO_AUTH_UNSUPPORTED',
      `${UNSUPPORTED_MONGO_AUTH[mechanism]} sign-in is not supported. Use a password, an X.509 certificate or LDAP.`
    );
  }
  const mode = tlsMode(config);
  if (mechanism === 'PLAIN' && mode === 'disable') {
    throw mongoError(
      'MONGO_TLS_REQUIRED',
      'LDAP sends the password as plain text, so it needs TLS. Turn TLS on under Security.'
    );
  }
  if (mechanism === 'MONGODB-X509' && (mode === 'disable' || !config.sslConfig?.clientCertPath)) {
    throw mongoError(
      'MONGO_CERTIFICATE',
      'X.509 sign-in needs TLS and a client certificate. Set both under Security.'
    );
  }
}

function tlsOptions(
  config: ConnectionConfig,
  readFile: (filePath: string) => Buffer
): MongoClientOptions {
  const mode = tlsMode(config);
  // Said out loud: an SRV name turns TLS on by itself.
  if (mode === 'disable') return { tls: false };
  const { caCertPath, clientCertPath, clientKeyPath } = config.sslConfig ?? {};
  const options: MongoClientOptions = { tls: true, rejectUnauthorized: mode !== 'require' };
  if (mode !== 'require' && caCertPath) options.ca = readFile(caCertPath);
  if (clientCertPath) {
    options.cert = readFile(clientCertPath);
    // MongoDB's own tools take one file with both.
    options.key = clientKeyPath ? readFile(clientKeyPath) : options.cert;
    const passphrase = config.mongoOptions?.tlsKeyPassphrase;
    if (passphrase) options.passphrase = passphrase;
  }
  if (config.tunnelSocketPath) {
    // The driver dials a socket, which has no name of its own to ask for or to check the certificate against.
    const host = config.tlsServername?.trim() || mongoHost(config);
    if (isIP(host) === 0) options.servername = host;
    else options.checkServerIdentity = (_socketHost, cert) => checkServerIdentity(host, cert);
  }
  if (mode === 'verify-ca') options.checkServerIdentity = () => undefined;
  return options;
}

function loginOptions(config: ConnectionConfig, password: string): MongoClientOptions {
  const mechanism = mongoAuthMechanism(config);
  const authSource = config.mongoOptions?.authSource?.trim();
  if (mechanism === 'MONGODB-X509') return { authMechanism: 'MONGODB-X509' };
  const username = config.user.trim();
  if (!username) return {};
  const auth = { username, password };
  if (mechanism === 'PLAIN') {
    return { auth, authMechanism: 'PLAIN', authSource: authSource || '$external' };
  }
  return {
    auth,
    ...(mechanism === 'SCRAM-SHA-1' || mechanism === 'SCRAM-SHA-256'
      ? { authMechanism: mechanism }
      : {}),
    ...(authSource ? { authSource } : {})
  };
}

/** The user's options that fit how this connection reaches its servers; the driver refuses the others. */
function fittingOptions(config: ConnectionConfig): MongoUriOption[] {
  const { options } = readMongoOptions(config.mongoOptions?.uriOptions);
  const servers = mongoServers(config);
  return options.filter(([name]) => {
    if (name === 'srvMaxHosts' || name === 'srvServiceName') return servers === 'srv';
    if (name === 'directConnection') return servers === 'one' && !config.tunnelSocketPath;
    if (name === 'loadBalanced') return !config.tunnelSocketPath;
    return true;
  });
}

/**
 * Whether to stay on the one server that was named. Through a tunnel, always: the driver would otherwise read the
 * member list and dial those addresses past the tunnel. Otherwise as `mongosh` does: unless the options ask for the
 * whole replica set.
 */
function connectsDirectly(config: ConnectionConfig, options: readonly MongoUriOption[]): boolean {
  if (config.tunnelSocketPath) return true;
  return (
    mongoServers(config) === 'one' &&
    !hasMongoOption(options, 'directConnection', 'replicaSet', 'loadBalanced')
  );
}

function hostList(config: ConnectionConfig): string {
  if (config.tunnelSocketPath) return encodeURIComponent(config.tunnelSocketPath);
  if (mongoServers(config) === 'srv') return checkedMongoHost(config);
  return mongoSeeds(config).map(formatMongoNode).join(',');
}

/** The driver's connection string and options for a saved connection. Throws for a sign-in or tunnel it cannot use. */
export function buildMongoClientSettings(
  config: ConnectionConfig,
  password: string,
  readFile: (filePath: string) => Buffer = filePath => fs.readFileSync(filePath)
): MongoClientSettings {
  assertSupported(config);
  const isSrv = mongoServers(config) === 'srv';
  const own = fittingOptions(config);
  const timeoutMs = Math.max(1, config.connectTimeoutSec ?? 10) * 1000;
  // Only for SRV, where the driver settles where the user is defined from this and the name's TXT record.
  const path = isSrv ? encodeURIComponent(config.database?.trim() ?? '') : '';
  const query = writeMongoOptions(own);
  return {
    uri: `mongodb${isSrv ? '+srv' : ''}://${hostList(config)}/${path}${query ? `?${query}` : ''}`,
    options: {
      ...(hasMongoOption(own, 'appName') ? {} : { appName: 'Darang' }),
      ...(hasMongoOption(own, 'serverSelectionTimeoutMS')
        ? {}
        : { serverSelectionTimeoutMS: timeoutMs }),
      connectTimeoutMS: timeoutMs,
      ...(connectsDirectly(config, own) ? { directConnection: true } : {}),
      ...tlsOptions(config, readFile),
      ...loginOptions(config, password)
    }
  };
}

const STOP_TIMEOUT_MS = 5_000;

/**
 * How to reach one server of a connected client, to stop an operation there. `connected` holds what an SRV name added to
 * the saved connection: TLS and where the user is defined.
 */
export function mongoStopSettings(
  base: MongoClientSettings,
  address: string,
  connected: Pick<MongoClient['options'], 'credentials' | 'tls' | 'loadBalanced'>,
  hasTunnel: boolean
): MongoClientSettings {
  const source = base.options.auth && connected.credentials?.source;
  return {
    // A tunnel and a load balancer have the one address the connection already names.
    uri: hasTunnel || connected.loadBalanced ? base.uri : `mongodb://${address}/`,
    options: {
      ...base.options,
      tls: connected.tls,
      ...(source ? { authSource: source } : {}),
      ...(connected.loadBalanced ? {} : { directConnection: true }),
      minPoolSize: 0,
      maxPoolSize: 5,
      connectTimeoutMS: STOP_TIMEOUT_MS,
      serverSelectionTimeoutMS: STOP_TIMEOUT_MS,
      socketTimeoutMS: STOP_TIMEOUT_MS
    }
  };
}
