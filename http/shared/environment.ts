import { isRecord } from '@shared/utils/guards';
import type { HttpAuth, HttpRequestSettings, HttpVariable } from './collection.types';
import { readAuth } from './collectionReader';
import { assignIds, readFields } from './fieldReader';
import { baseOriginOf } from './origins';
import { readRoute, type HttpRoute } from './route';

/** What an environment holds, sealed as a whole. Nothing here reaches the window with its secret values. */
export interface HttpEnvironment {
  /** May use the environment's own variables. */
  baseUrl: string;
  variables: HttpVariable[];
  secrets: HttpSecret[];
  /** Where secrets may go, besides the origin of `baseUrl`. */
  allowedOrigins: string[];
  /** What requests use that name no sign-in, and are in no folder or collection that does. */
  auth?: HttpAuth;
  /** Whether to ask before a request that can change data, when the environment is a production one. */
  asksBeforeChanges: boolean;
  network: HttpNetworkSettings;
}

export interface HttpSecret {
  id: string;
  name: string;
  value: string;
}

/** What can weaken a connection. Only an environment has these: a collection may come from someone else. */
export interface HttpNetworkSettings {
  /** Not with a proxy. */
  route?: HttpRoute;
  proxy: HttpProxy;
  verifiesCertificates: boolean;
  /** Extra trusted certificates, as a file on this device. */
  caFile?: string;
  clientCertificate?: HttpClientCertificate;
  /** Whether a redirect may lead from `https` to `http`. */
  allowsInsecureRedirect: boolean;
}

export type HttpProxy =
  | { kind: 'none' }
  | {
      kind: 'manual';
      url: string;
      username?: string;
      password?: string;
      /** Hosts reached without the proxy. */
      bypass: string[];
    };

export interface HttpClientCertificate {
  /** PEM, or a PKCS #12 archive that holds the key too. */
  certificateFile: string;
  /** Without it, the key is in `certificateFile`. */
  keyFile?: string;
  passphrase?: string;
}

export const DEFAULT_NETWORK: Readonly<HttpNetworkSettings> = Object.freeze({
  proxy: Object.freeze({ kind: 'none' }),
  verifiesCertificates: true,
  allowsInsecureRedirect: false
});

export type ParsedEnvironment =
  | { ok: true; environment: HttpEnvironment }
  | {
      ok: false;
      reason:
        'not-an-environment' | 'invalid-proxy' | 'invalid-route' | 'invalid-client-certificate';
    };

const textOr = (value: unknown, fallback: string): string =>
  typeof value === 'string' ? value : fallback;

const optionalText = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const textList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter(entry => typeof entry === 'string') : [];

function readSecrets(value: unknown): HttpSecret[] {
  const records = Array.isArray(value) ? value.filter(isRecord) : [];
  const ids = assignIds(records, 'secret');
  return records.map((record, index) => ({
    ...record,
    id: ids[index],
    name: textOr(record.name, ''),
    value: textOr(record.value, '')
  }));
}

function readProxy(value: unknown): HttpProxy | undefined {
  if (value === undefined) return { kind: 'none' };
  if (!isRecord(value)) return undefined;
  if (value.kind === 'none') return { ...value, kind: 'none' };
  if (value.kind !== 'manual' || typeof value.url !== 'string' || value.url.trim() === '') {
    return undefined;
  }
  return {
    ...value,
    kind: 'manual',
    url: value.url,
    username: optionalText(value.username),
    password: optionalText(value.password),
    bypass: textList(value.bypass)
  };
}

/**
 * Reads an unsealed environment. Missing settings take the safe value. Network settings that cannot be read
 * are refused rather than left out: sending without them could go around what the user set up.
 */
export function parseEnvironment(value: unknown): ParsedEnvironment {
  if (!isRecord(value)) return { ok: false, reason: 'not-an-environment' };
  const { network = {} } = value;
  if (!isRecord(network)) return { ok: false, reason: 'not-an-environment' };
  const proxy = readProxy(network.proxy);
  if (!proxy) return { ok: false, reason: 'invalid-proxy' };
  const route = readRoute(network.route);
  // Both at once is no route either: whichever was used, the other would be gone around.
  if (network.route !== undefined && (!route || proxy.kind !== 'none')) {
    return { ok: false, reason: 'invalid-route' };
  }
  let clientCertificate: HttpClientCertificate | undefined;
  if (network.clientCertificate !== undefined) {
    const record = isRecord(network.clientCertificate) ? network.clientCertificate : {};
    const certificateFile = optionalText(record.certificateFile);
    const keyFile = optionalText(record.keyFile);
    if (!certificateFile) return { ok: false, reason: 'invalid-client-certificate' };
    clientCertificate = {
      ...record,
      certificateFile,
      keyFile,
      passphrase: optionalText(record.passphrase)
    };
  }
  return {
    ok: true,
    environment: {
      ...value,
      baseUrl: textOr(value.baseUrl, ''),
      variables: readFields(value.variables),
      secrets: readSecrets(value.secrets),
      allowedOrigins: textList(value.allowedOrigins),
      auth: readAuth(value.auth),
      asksBeforeChanges: value.asksBeforeChanges !== false,
      network: {
        ...network,
        route,
        proxy,
        verifiesCertificates: network.verifiesCertificates !== false,
        caFile: optionalText(network.caFile),
        clientCertificate,
        allowsInsecureRedirect: network.allowsInsecureRedirect === true
      }
    }
  };
}

export interface ConnectionOptions {
  timeoutMs?: number;
  followsRedirects: boolean;
  network: Readonly<HttpNetworkSettings>;
  /** The environment's own origin: the only one a route into a cluster leads to. */
  baseOrigin?: string;
}

/** How to connect for one request. Whatever else its settings carry, the network part is the environment's. */
export function connectionOptions(
  settings: HttpRequestSettings | undefined,
  environment: Pick<HttpEnvironment, 'network' | 'baseUrl' | 'variables' | 'secrets'> | undefined
): ConnectionOptions {
  return {
    timeoutMs: settings?.timeoutMs,
    followsRedirects: settings?.followRedirects ?? true,
    network: environment?.network ?? DEFAULT_NETWORK,
    baseOrigin: environment && baseOriginOf(environment)
  };
}

/** The files on this device an environment connects with. */
export function certificateFilesOf({ caFile, clientCertificate }: HttpNetworkSettings): string[] {
  const { certificateFile, keyFile } = clientCertificate ?? {};
  return [caFile, certificateFile, keyFile].filter(path => path !== undefined);
}

export interface SecretValue {
  name: string;
  value: string;
}

/** Every secret value an environment holds, for finding them in text. */
export function environmentSecretValues(
  environment: Pick<HttpEnvironment, 'secrets' | 'network'>
): SecretValue[] {
  const { proxy, clientCertificate } = environment.network;
  const values: SecretValue[] = environment.secrets.map(({ name, value }) => ({ name, value }));
  if (proxy.kind === 'manual' && proxy.password) {
    values.push({ name: 'proxy password', value: proxy.password });
  }
  if (clientCertificate?.passphrase) {
    values.push({ name: 'key passphrase', value: clientCertificate.passphrase });
  }
  return values;
}
