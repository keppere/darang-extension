// ──────────────────────────────────────────────
// mssqlConfig.ts — builds tedious connection options from ConnectionConfig.
// ──────────────────────────────────────────────

import * as fs from 'fs';
import * as net from 'net';
import type {
  ConnectionAuthentication,
  ConnectionConfiguration as TediousConnectionConfig
} from 'tedious';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { connectTimeoutMs } from '@host/worker/dialect';

/** Public client id of the Azure CLI, the same default `@azure/identity` uses for interactive
 *  sign-in. tedious insists on a client id for the password flow, so an empty field falls back to it. */
export const ENTRA_DEFAULT_CLIENT_ID = '04b07795-8ddb-461a-bbee-02f9e1bf7b46';

type EntraPasswordOptions = Extract<
  ConnectionAuthentication,
  { type: 'azure-active-directory-password' }
>['options'];

/**
 * Builds tedious ConnectionConfig from Darang's ConnectionConfig + password.
 */
export function buildTediousConfig(
  config: ConnectionConfig,
  password?: string,
  targetDatabase?: string,
  accessToken?: string
): TediousConnectionConfig {
  const mssqlOpts = config.mssqlOptions;
  // "host\INSTANCE" typed into the host field is a named instance, not a host name.
  const hostField = config.host || '';
  const backslash = hostField.indexOf('\\');
  const host = backslash > 0 ? hostField.slice(0, backslash).trim() : hostField;
  const instanceName =
    mssqlOpts?.instanceName ||
    (backslash > 0 ? hostField.slice(backslash + 1).trim() : '') ||
    undefined;
  // A named instance is found through the SQL Browser, so the form's default port must not be sent with
  // it (tedious refuses both). A port the user changed is kept; tedious then reports the conflict.
  const port = instanceName
    ? Number(config.port) === 1433
      ? undefined
      : config.port
    : config.port || 1433;
  const authType = mssqlOpts?.authType ?? 'sql';
  const isEntra =
    authType === 'entra-password' ||
    authType === 'entra-service-principal' ||
    authType === 'entra-interactive';

  // SSL/TLS configuration
  const sslMode = config.sslConfig?.mode ?? (config.ssl ? 'require' : 'disable');
  let encrypt: boolean | 'strict' = false;
  let trustServerCertificate = true;

  if (mssqlOpts?.strictTds) {
    encrypt = 'strict';
    trustServerCertificate = false;
  } else if (sslMode === 'disable') {
    encrypt = isEntra ? true : false;
    trustServerCertificate = true;
  } else if (sslMode === 'require') {
    encrypt = true;
    trustServerCertificate = true;
  } else if (sslMode === 'verify-ca' || sslMode === 'verify-full') {
    encrypt = true;
    trustServerCertificate = false;
  }

  const cryptoCredentialsDetails: { ca?: Buffer[]; cert?: Buffer; key?: Buffer } = {};
  if (config.sslConfig?.caCertPath && fs.existsSync(config.sslConfig.caCertPath)) {
    cryptoCredentialsDetails.ca = [fs.readFileSync(config.sslConfig.caCertPath)];
  }
  if (config.sslConfig?.clientCertPath && fs.existsSync(config.sslConfig.clientCertPath)) {
    cryptoCredentialsDetails.cert = fs.readFileSync(config.sslConfig.clientCertPath);
  }
  if (config.sslConfig?.clientKeyPath && fs.existsSync(config.sslConfig.clientKeyPath)) {
    cryptoCredentialsDetails.key = fs.readFileSync(config.sslConfig.clientKeyPath);
  }

  // Server name for TLS SNI
  const serverName = config.tlsServername || (host && !net.isIP(host) ? host : undefined);

  // Authentication configuration
  let authentication: ConnectionAuthentication;

  switch (authType) {
    case 'ntlm':
      authentication = {
        type: 'ntlm',
        options: {
          userName: config.user,
          password: password ?? config.password ?? '',
          domain: mssqlOpts?.domain || ''
        }
      };
      break;
    case 'entra-password': {
      const options: Omit<EntraPasswordOptions, 'tenantId'> & { tenantId?: string } = {
        userName: config.user || '',
        password: password ?? config.password ?? '',
        clientId: mssqlOpts?.clientId?.trim() || ENTRA_DEFAULT_CLIENT_ID
      };
      if (mssqlOpts?.tenantId?.trim()) options.tenantId = mssqlOpts.tenantId.trim();
      // tedious types tenantId as required, but leaving it out is valid (it falls back to 'common').
      authentication = {
        type: 'azure-active-directory-password',
        options
      } as ConnectionAuthentication;
      break;
    }
    case 'entra-service-principal': {
      // tedious requires both ids as strings for a service principal.
      const clientId = mssqlOpts?.clientId?.trim();
      const tenantId = mssqlOpts?.tenantId?.trim();
      if (!clientId || !tenantId) {
        throw new Error('A service principal needs both a tenant ID and a client ID.');
      }
      const options = {
        clientSecret: password ?? config.password ?? '',
        clientId,
        tenantId
      };
      authentication = {
        type: 'azure-active-directory-service-principal-secret',
        options
      };
      break;
    }
    case 'entra-interactive': {
      if (!accessToken) {
        throw new Error('Access token is required for Entra interactive authentication');
      }
      authentication = {
        type: 'azure-active-directory-access-token',
        options: {
          token: accessToken
        }
      };
      break;
    }
    case 'sql':
    default:
      authentication = {
        type: 'default',
        options: {
          userName: config.user || 'sa',
          password: password ?? config.password ?? ''
        }
      };
      break;
  }

  const tediousConfig: TediousConnectionConfig = {
    server: host || '127.0.0.1',
    authentication,
    options: {
      port,
      database: targetDatabase || config.database || 'master',
      instanceName,
      connectTimeout: connectTimeoutMs(config),
      // 0/no-limit, matching SSMS. Math.max + the `|| 0` guard against a stray NaN — Node's
      // setTimeout(fn, NaN) fires almost immediately, which would time out every query.
      requestTimeout: Math.max(0, Number(mssqlOpts?.requestTimeoutSec) || 0) * 1000,
      readOnlyIntent: mssqlOpts?.readOnlyIntent ?? false,
      multiSubnetFailover: mssqlOpts?.multiSubnetFailover ?? false,
      appName: mssqlOpts?.applicationName || 'Darang',
      packetSize: mssqlOpts?.packetSize || 4096,
      useColumnNames: false, // Deliver rows as column arrays so duplicate/empty names can be deduped
      rowCollectionOnRequestCompletion: false,
      rowCollectionOnDone: false,
      useUTC: true,
      enableArithAbort: true, // Matches SSMS to ensure filtered-index/computed-column compatibility
      datefirst: 7,
      encrypt,
      trustServerCertificate,
      ...(serverName ? { serverName } : {}),
      ...(Object.keys(cryptoCredentialsDetails).length > 0 ? { cryptoCredentialsDetails } : {})
    }
  };

  // SSH tunnel socket path
  if (config.tunnelSocketPath && tediousConfig.options) {
    const socketPath = config.tunnelSocketPath;
    tediousConfig.options.connector = () => {
      return new Promise<net.Socket>((resolve, reject) => {
        const socket = net.createConnection(socketPath, () => {
          resolve(socket);
        });
        socket.on('error', reject);
      });
    };
  }

  return tediousConfig;
}
