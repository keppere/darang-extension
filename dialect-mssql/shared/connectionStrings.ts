// SQL Server connection strings: JDBC (`jdbc:sqlserver://…`), ADO.NET key/value lists and the `host\instance,port`
// host forms both use. The connection dialog's paste box and URI field reach them through `connectionInput.parseUri`.

import type { MssqlOptions } from '@shared/types/connection.types';
import type { ParsedConnectionInfo } from '@host/shared/dialects/core';

/**
 * Normalizes a SQL Server host string which may have forms like:
 * - `tcp:host,1433`
 * - `tcp:host\INSTANCE,1433`
 * - `host\INSTANCE`
 * - `host:1433`
 * - `host,1433`
 * - `[::1]:1433`
 */
export function parseMssqlServer(raw: string): {
  host: string;
  port?: number;
  instanceName?: string;
} {
  let s = raw.trim();
  if (/^tcp:/i.test(s)) {
    s = s.slice(4).trim();
  }

  let port: number | undefined;
  let instanceName: string | undefined;

  // Check for comma-separated port (e.g. "host,1433" or "host\INSTANCE,1433")
  if (s.includes(',')) {
    const commaIdx = s.lastIndexOf(',');
    const p = parseInt(s.slice(commaIdx + 1).trim(), 10);
    if (!isNaN(p) && p > 0 && p <= 65535) {
      port = p;
      s = s.slice(0, commaIdx).trim();
    }
  } else if (/^\[.+\]:(\d+)$/.test(s)) {
    const m = s.match(/^\[(.+)\]:(\d+)$/);
    if (m) {
      s = m[1].trim();
      const p = parseInt(m[2], 10);
      if (!isNaN(p) && p > 0 && p <= 65535) port = p;
    }
  } else if (/:(\d+)$/.test(s) && !s.includes(']')) {
    const lastColon = s.lastIndexOf(':');
    const p = parseInt(s.slice(lastColon + 1).trim(), 10);
    if (!isNaN(p) && p > 0 && p <= 65535) {
      port = p;
      s = s.slice(0, lastColon).trim();
    }
  }

  // Check for instance name, e.g. "host\SQLEXPRESS"
  if (s.includes('\\')) {
    const [h, inst] = s.split('\\', 2);
    s = h.trim();
    if (inst?.trim()) {
      instanceName = inst.trim();
    }
  }

  // SSMS/ADO.NET local-server aliases — not resolvable by Node's DNS.
  if (s === '(local)' || s === '.') {
    s = 'localhost';
  }

  if (s.startsWith('[') && s.endsWith(']')) {
    s = s.slice(1, -1);
  }

  return { host: s, port, instanceName };
}

/**
 * Parses semicolon-separated key=value pairs, handling single/double-quoted
 * values, escaped quotes and {braced} values.
 */
function parseSemicolonKvs(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  let i = 0;
  const n = raw.length;

  while (i < n) {
    while (i < n && (raw[i] === ';' || /\s/.test(raw[i]))) i++;
    if (i >= n) break;

    const keyStart = i;
    while (i < n && raw[i] !== '=' && raw[i] !== ';') i++;
    if (i >= n || raw[i] === ';') continue;

    const key = raw.slice(keyStart, i).trim().toLowerCase();
    i++; // skip '='

    while (i < n && /\s/.test(raw[i])) i++;
    if (i >= n) {
      map.set(key, '');
      break;
    }

    let val = '';
    const quote = raw[i] === "'" || raw[i] === '"' ? raw[i] : null;
    if (raw[i] === '{') {
      // {…} holds a value verbatim, so ';', '=' and quotes inside it are data. A literal '}' is written '}}'.
      i++;
      while (i < n) {
        if (raw[i] === '}') {
          if (raw[i + 1] === '}') {
            val += '}';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        val += raw[i];
        i++;
      }
      while (i < n && raw[i] !== ';') i++;
      if (i < n && raw[i] === ';') i++;
    } else if (quote) {
      i++; // skip quote
      let valStart = i;
      while (i < n) {
        if (raw[i] === quote) {
          if (i + 1 < n && raw[i + 1] === quote) {
            val += raw.slice(valStart, i) + quote;
            i += 2;
            valStart = i;
            continue;
          } else {
            val += raw.slice(valStart, i);
            i++;
            break;
          }
        }
        i++;
      }
      while (i < n && raw[i] !== ';') i++;
      if (i < n && raw[i] === ';') i++;
    } else {
      const valStart = i;
      while (i < n && raw[i] !== ';') i++;
      val = raw.slice(valStart, i).trim();
      if (i < n && raw[i] === ';') i++;
    }

    if (key) {
      map.set(key, val);
    }
  }

  return map;
}

function applyMssqlTls(
  info: ParsedConnectionInfo,
  mssqlOptions: MssqlOptions,
  rawEncrypt?: string,
  rawTrustCert?: string
): void {
  const enc = rawEncrypt?.toLowerCase().trim();
  const trust = rawTrustCert?.toLowerCase().trim();

  if (enc === 'strict') {
    info.ssl = true;
    // Cosmetic only: mssqlConfig.ts's strictTds check takes precedence over sslMode at connect
    // time either way, so this doesn't change the actual TLS behavior — but 'require' would
    // display as "unverified" in the Security section while strictTds (always verified) is on.
    info.sslMode = 'verify-full';
    mssqlOptions.strictTds = true;
    return;
  }

  const isEncTrue = enc === 'true' || enc === 'yes' || enc === '1';
  const isEncFalse = enc === 'false' || enc === 'no' || enc === '0' || enc === 'optional';
  const isTrustTrue = trust === 'true' || trust === 'yes' || trust === '1';
  const isTrustFalse = trust === 'false' || trust === 'no' || trust === '0';

  if (isEncTrue) {
    info.ssl = true;
    if (isTrustTrue) {
      info.sslMode = 'require';
    } else if (isTrustFalse) {
      info.sslMode = 'verify-full';
    } else {
      info.sslMode = 'verify-full';
    }
  } else if (isEncFalse) {
    info.ssl = false;
    info.sslMode = 'disable';
  } else if (isTrustTrue) {
    info.ssl = true;
    info.sslMode = 'require';
  }
}

function parseJdbc(val: string): ParsedConnectionInfo | null {
  const rest = val.slice('jdbc:sqlserver://'.length).trim();
  if (!rest) return null;

  const semicolonIdx = rest.indexOf(';');
  const hostPart = semicolonIdx === -1 ? rest : rest.slice(0, semicolonIdx);
  const paramsPart = semicolonIdx === -1 ? '' : rest.slice(semicolonIdx + 1);

  const parsedHost = parseMssqlServer(hostPart);
  if (!parsedHost.host) return null;

  const info: ParsedConnectionInfo = {
    dialect: 'mssql',
    host: parsedHost.host,
    port: parsedHost.port ?? (parsedHost.instanceName ? undefined : 1433)
  };

  const mssqlOptions: MssqlOptions = {};
  if (parsedHost.instanceName) {
    mssqlOptions.instanceName = parsedHost.instanceName;
  }

  const kvs = parseSemicolonKvs(paramsPart);

  const db = kvs.get('databasename') || kvs.get('database');
  if (db) info.database = db;

  const user = kvs.get('user') || kvs.get('username');
  if (user) {
    if (user.includes('\\')) {
      const [domain, u] = user.split('\\', 2);
      mssqlOptions.domain = domain;
      mssqlOptions.authType = 'ntlm';
      info.user = u;
    } else {
      info.user = user;
    }
  }
  const password = kvs.get('password');
  if (password !== undefined) info.password = password;

  const inst = kvs.get('instancename');
  if (inst) mssqlOptions.instanceName = inst;

  const portStr = kvs.get('portnumber');
  if (portStr) {
    const p = parseInt(portStr, 10);
    if (!isNaN(p) && p > 0 && p <= 65535) info.port = p;
  }

  const timeoutStr = kvs.get('logintimeout');
  if (timeoutStr) {
    const t = parseInt(timeoutStr, 10);
    if (!isNaN(t) && t > 0) info.connectTimeoutSec = t;
  }

  applyMssqlTls(info, mssqlOptions, kvs.get('encrypt'), kvs.get('trustservercertificate'));

  if (Object.keys(mssqlOptions).length > 0) {
    info.mssqlOptions = mssqlOptions;
  }

  return info;
}

const ADO_SERVER_KEYS = ['server', 'data source', 'address', 'addr', 'network address'];

function parseAdoNet(val: string): ParsedConnectionInfo | null {
  if (/^[a-zA-Z0-9+]+:\/\//.test(val)) return null;

  const kvs = parseSemicolonKvs(val);
  const serverKey = ADO_SERVER_KEYS.find(k => kvs.has(k));
  if (!serverKey && !kvs.has('initial catalog')) return null;

  const rawServer = serverKey ? kvs.get(serverKey) : undefined;
  if (!rawServer && !kvs.has('initial catalog')) return null;

  const parsedHost = rawServer ? parseMssqlServer(rawServer) : { host: '' };
  if (!parsedHost.host && !kvs.has('initial catalog')) return null;

  const info: ParsedConnectionInfo = {
    dialect: 'mssql',
    host: parsedHost.host || '127.0.0.1',
    port: parsedHost.port ?? (parsedHost.instanceName ? undefined : 1433)
  };

  const mssqlOptions: MssqlOptions = {};
  if (parsedHost.instanceName) {
    mssqlOptions.instanceName = parsedHost.instanceName;
  }

  const db = kvs.get('initial catalog') || kvs.get('database');
  if (db) info.database = db;

  const user = kvs.get('user id') || kvs.get('uid') || kvs.get('user');
  if (user) {
    if (user.includes('\\')) {
      const [domain, u] = user.split('\\', 2);
      mssqlOptions.domain = domain;
      mssqlOptions.authType = 'ntlm';
      info.user = u;
    } else {
      info.user = user;
    }
  }
  // A standalone `Domain=` key (rather than `domain\user` embedded in the user id) also implies
  // NTLM. Explicit Windows-Integrated Auth (`Integrated Security=SSPI`, no username/password at
  // all) is out of v1 scope (plan doc D3) and deliberately not recognized here.
  const standaloneDomain = kvs.get('domain');
  if (standaloneDomain) {
    mssqlOptions.domain = standaloneDomain;
    mssqlOptions.authType = 'ntlm';
  }

  const auth = kvs.get('authentication');
  if (auth) {
    const norm = auth.toLowerCase().replace(/[\s_-]/g, '');
    if (norm === 'activedirectorypassword' || norm === 'entrapassword') {
      mssqlOptions.authType = 'entra-password';
    } else if (norm === 'activedirectoryserviceprincipal' || norm === 'entraserviceprincipal') {
      mssqlOptions.authType = 'entra-service-principal';
    } else if (norm === 'activedirectoryinteractive' || norm === 'entrainteractive') {
      mssqlOptions.authType = 'entra-interactive';
    }
  }
  const tenantId = kvs.get('tenant id') || kvs.get('tenantid');
  if (tenantId) mssqlOptions.tenantId = tenantId;
  const clientId = kvs.get('client id') || kvs.get('clientid');
  if (clientId) mssqlOptions.clientId = clientId;
  const password = kvs.get('password') || kvs.get('pwd');
  if (password !== undefined) info.password = password;

  const appName = kvs.get('application name') || kvs.get('app');
  if (appName) mssqlOptions.applicationName = appName;

  const timeoutStr =
    kvs.get('connection timeout') || kvs.get('connect timeout') || kvs.get('timeout');
  if (timeoutStr) {
    const t = parseInt(timeoutStr, 10);
    if (!isNaN(t) && t > 0) info.connectTimeoutSec = t;
  }

  applyMssqlTls(
    info,
    mssqlOptions,
    kvs.get('encrypt'),
    kvs.get('trustservercertificate') || kvs.get('trust server certificate')
  );

  if (Object.keys(mssqlOptions).length > 0) {
    info.mssqlOptions = mssqlOptions;
  }

  return info;
}

/** A JDBC URL or an ADO.NET connection string for SQL Server, or null. */
export function parseSqlServerConnectionString(raw: string): ParsedConnectionInfo | null {
  return /^jdbc:sqlserver:\/\//i.test(raw) ? parseJdbc(raw) : parseAdoNet(raw);
}
