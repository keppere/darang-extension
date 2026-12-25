import { readFile } from 'node:fs/promises';
import { createSecureContext, type SecureContext, type SecureContextOptions } from 'node:tls';
import { errorCode, errorMessage } from '@shared/utils/errors';
import type {
  HttpClientCertificate,
  HttpNetworkSettings,
  HttpProxy
} from '@ext/http/shared/environment';
import { baseNameOf } from '@ext/http/shared/fileGrants';
import { PROXY_URL_HINT } from '@ext/http/shared/networkForm';
import { bypassesProxy, parseProxyUrl } from '@ext/http/shared/proxy';
import { ExplainedError } from './connectionErrors';
import type { Trust } from './secureContext';
import type { Tunnel, TunnelClient } from './tunnels';

export interface ProxyServer {
  url: URL;
  /** The value of `Proxy-Authorization`. */
  authorization?: string;
}

/** How one send connects, with its files read. */
export interface SendNetwork {
  verifiesCertificates: boolean;
  /** Set when the environment has a route: every connection then goes through what this opens, or is not made. */
  openTunnel?: (url: URL, signal: AbortSignal) => Promise<Tunnel>;
  /** The proxy for this address, or `undefined` when it is reached directly. */
  proxyFor(url: URL): ProxyServer | undefined;
  secureContext(usesClientCertificate: boolean): SecureContext;
}

async function readCertificate(path: string, what: string): Promise<Buffer> {
  try {
    return await readFile(path);
  } catch (err) {
    const reason = errorCode(err) === 'ENOENT' ? 'it is not there' : errorMessage(err);
    throw new ExplainedError(`The ${what} "${baseNameOf(path)}" could not be read: ${reason}.`);
  }
}

function readProxy(proxy: HttpProxy): { server: ProxyServer; bypass: string[] } | undefined {
  if (proxy.kind === 'none') return undefined;
  const url = parseProxyUrl(proxy.url);
  if (!url) {
    throw new ExplainedError(`The proxy of this environment cannot be used. ${PROXY_URL_HINT}`);
  }
  const { username = '', password = '' } = proxy;
  const credentials = Buffer.from(`${username}:${password}`).toString('base64');
  const authorization = username === '' && password === '' ? undefined : `Basic ${credentials}`;
  return { server: { url, authorization }, bypass: proxy.bypass };
}

/** PEM files, or one PKCS #12 archive (`.p12`, `.pfx`) that holds the key too. */
async function readClientCertificate({
  certificateFile,
  keyFile,
  passphrase
}: HttpClientCertificate): Promise<SecureContextOptions> {
  const certificate = await readCertificate(certificateFile, 'client certificate');
  if (!certificate.includes('-----BEGIN')) return { pfx: certificate, passphrase };
  const key = keyFile ? await readCertificate(keyFile, 'key') : certificate;
  return { cert: certificate, key, passphrase };
}

/** Node skips an empty one without a word, and the send would go on without it. */
async function readAuthority(path: string): Promise<string> {
  const text = (await readCertificate(path, 'CA file')).toString();
  if (text.includes('-----BEGIN')) return text;
  throw new ExplainedError(noCertificate(path));
}

const noCertificate = (caFile: string): string =>
  `The CA file "${baseNameOf(caFile)}" holds no certificate.`;

function createContext(options: SecureContextOptions, problem: string): SecureContext {
  try {
    return createSecureContext(options);
  } catch {
    // The reason is a library's code, and differs by format.
    throw new ExplainedError(problem);
  }
}

/** Reads what an environment says of its connections. What cannot be read stops the send: nothing goes without it. */
export async function openNetwork(
  settings: Readonly<HttpNetworkSettings>,
  trust: Trust,
  tunnels: Pick<TunnelClient, 'open'>
): Promise<SendNetwork> {
  const { route, caFile, clientCertificate, verifiesCertificates } = settings;
  const proxy = readProxy(settings.proxy);
  const ca = [...trust.certificates()];
  if (caFile) ca.push(await readAuthority(caFile));
  const shared = caFile ? createContext({ ca }, noCertificate(caFile)) : trust.context();
  const withClient =
    clientCertificate &&
    createContext(
      { ca, ...(await readClientCertificate(clientCertificate)) },
      'The client certificate could not be opened: its passphrase is wrong, or its key is missing or another one.'
    );
  return {
    verifiesCertificates,
    openTunnel: route && ((url, signal) => tunnels.open(route, url, signal)),
    proxyFor: url => (proxy && !bypassesProxy(url, proxy.bypass) ? proxy.server : undefined),
    secureContext: usesClientCertificate =>
      usesClientCertificate && withClient ? withClient : shared
  };
}
