import type { HttpClientCertificate, HttpNetworkSettings, HttpProxy } from './environment';
import { parseProxyUrl } from './proxy';
import { changedRoute, routeFormOf, type HttpRoute } from './route';

/**
 * Network settings as the window edits them. `hasPassword` and `hasPassphrase` say that main holds one: sent back, they
 * keep it. A new one replaces it, and main never fills it in.
 */
export interface HttpNetworkForm {
  /** Without a proxy. */
  route?: HttpRoute;
  proxy?: {
    url: string;
    username?: string;
    hasPassword?: boolean;
    password?: string;
    bypass: string[];
  };
  verifiesCertificates: boolean;
  caFile?: string;
  clientCertificate?: Omit<HttpClientCertificate, 'passphrase'> & {
    hasPassphrase?: boolean;
    passphrase?: string;
  };
  allowsInsecureRedirect: boolean;
}

/** Names each field it passes on, so nothing secret reaches the window. */
export function networkFormOf(network: Readonly<HttpNetworkSettings>): HttpNetworkForm {
  const { route, proxy, clientCertificate, verifiesCertificates, caFile, allowsInsecureRedirect } =
    network;
  return {
    route: route && routeFormOf(route),
    proxy:
      proxy.kind === 'manual'
        ? {
            url: proxy.url,
            username: proxy.username,
            hasPassword: proxy.password !== undefined,
            bypass: proxy.bypass
          }
        : undefined,
    verifiesCertificates,
    caFile,
    clientCertificate: clientCertificate && {
      certificateFile: clientCertificate.certificateFile,
      keyFile: clientCertificate.keyFile,
      hasPassphrase: clientCertificate.passphrase !== undefined
    },
    allowsInsecureRedirect
  };
}

/** The settings after an edit. What a later version stored besides stays. */
export function changedNetwork(
  stored: Readonly<HttpNetworkSettings>,
  form: HttpNetworkForm
): HttpNetworkSettings {
  const storedProxy = stored.proxy.kind === 'manual' ? stored.proxy : undefined;
  const { proxy: proxyForm, clientCertificate: certificateForm } = form;
  // A password goes to the proxy it was entered for, and to no other.
  const isSameProxy =
    storedProxy?.url === proxyForm?.url.trim() && storedProxy?.username === proxyForm?.username;
  const storedCertificate = stored.clientCertificate;
  const isSameCertificate =
    storedCertificate?.certificateFile === certificateForm?.certificateFile &&
    storedCertificate?.keyFile === certificateForm?.keyFile;
  // A route and a proxy together could not be read back.
  const proxy: HttpProxy =
    proxyForm && !form.route
      ? {
          ...storedProxy,
          kind: 'manual',
          url: proxyForm.url.trim(),
          username: proxyForm.username,
          password:
            proxyForm.password ??
            (proxyForm.hasPassword && isSameProxy ? storedProxy?.password : undefined),
          bypass: proxyForm.bypass
        }
      : { kind: 'none' };
  return {
    ...stored,
    route: changedRoute(stored.route, form.route),
    proxy,
    verifiesCertificates: form.verifiesCertificates,
    caFile: form.caFile,
    clientCertificate: certificateForm && {
      ...storedCertificate,
      certificateFile: certificateForm.certificateFile,
      keyFile: certificateForm.keyFile,
      passphrase:
        certificateForm.passphrase ??
        (certificateForm.hasPassphrase && isSameCertificate
          ? storedCertificate?.passphrase
          : undefined)
    },
    allowsInsecureRedirect: form.allowsInsecureRedirect
  };
}

export const PROXY_URL_HINT =
  'Enter an address like http://proxy.example.com:8080, without a user name in it.';

export const hasProxyProblem = ({ proxy }: Pick<HttpNetworkForm, 'proxy'>): boolean =>
  proxy !== undefined && parseProxyUrl(proxy.url) === undefined;
