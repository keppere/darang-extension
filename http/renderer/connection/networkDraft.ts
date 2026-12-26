import type { HttpNetworkForm } from '@ext/http/shared/networkForm';
import { parseKubePort, routeItemId, type HttpRoute } from '@ext/http/shared/route';

/** The route of the form. What only a cluster needs stays filled in while a host is chosen. */
export interface RouteDraft {
  /** The kind of route, or `undefined` to connect directly. */
  through?: 'sshTunnel' | 'kubeTunnel';
  itemId: string;
  namespace: string;
  targetKind: 'service' | 'pod';
  targetName: string;
  port: string;
}

/** The fields of the Network section. What a switch hides stays filled in until the dialog closes. */
export interface NetworkDraft {
  route: RouteDraft;
  usesProxy: boolean;
  proxyUrl: string;
  proxyUsername: string;
  /** Typed here, or `undefined` for the saved one. */
  proxyPassword?: string;
  /** The proxy and user the saved password is for. Another one never gets it. */
  savedProxy?: { url: string; username: string };
  /** One host per line. */
  proxyBypass: string;
  verifiesCertificates: boolean;
  caFile?: string;
  certificateFile?: string;
  keyFile?: string;
  passphrase?: string;
  hasPassphrase: boolean;
  allowsInsecureRedirect: boolean;
}

const emptyRouteDraft = (): RouteDraft => ({
  itemId: '',
  namespace: '',
  targetKind: 'service',
  targetName: '',
  port: ''
});

function routeDraftOf(route: HttpRoute | undefined): RouteDraft {
  if (!route) return emptyRouteDraft();
  const itemId = routeItemId(route);
  if (route.sshTunnel) return { ...emptyRouteDraft(), through: 'sshTunnel', itemId };
  const { namespace, kind, name, port } = route.kubeTunnel;
  return {
    through: 'kubeTunnel',
    itemId,
    namespace,
    targetKind: kind,
    targetName: name,
    port: String(port)
  };
}

function routeFromDraft(draft: RouteDraft): HttpRoute | undefined {
  switch (draft.through) {
    case undefined:
      return undefined;
    case 'sshTunnel':
      return { sshTunnel: { hostId: draft.itemId } };
    case 'kubeTunnel':
      return {
        kubeTunnel: {
          clusterId: draft.itemId,
          namespace: draft.namespace.trim(),
          kind: draft.targetKind,
          name: draft.targetName.trim(),
          port: parseKubePort(draft.port)
        }
      };
    default:
      return draft.through satisfies never;
  }
}

export const emptyNetworkDraft = (): NetworkDraft => ({
  route: emptyRouteDraft(),
  usesProxy: false,
  proxyUrl: '',
  proxyUsername: '',
  proxyBypass: '',
  verifiesCertificates: true,
  hasPassphrase: false,
  allowsInsecureRedirect: false
});

export function networkDraftOf({
  route,
  proxy,
  clientCertificate,
  verifiesCertificates,
  caFile,
  allowsInsecureRedirect
}: HttpNetworkForm): NetworkDraft {
  return {
    route: routeDraftOf(route),
    usesProxy: proxy !== undefined,
    proxyUrl: proxy?.url ?? '',
    proxyUsername: proxy?.username ?? '',
    savedProxy: proxy?.hasPassword ? { url: proxy.url, username: proxy.username ?? '' } : undefined,
    proxyBypass: proxy?.bypass.join('\n') ?? '',
    verifiesCertificates,
    caFile,
    certificateFile: clientCertificate?.certificateFile,
    keyFile: clientCertificate?.keyFile,
    hasPassphrase: clientCertificate?.hasPassphrase ?? false,
    allowsInsecureRedirect
  };
}

export const hasSavedProxyPassword = ({
  savedProxy,
  proxyUrl,
  proxyUsername
}: NetworkDraft): boolean =>
  savedProxy !== undefined &&
  savedProxy.url === proxyUrl.trim() &&
  savedProxy.username === proxyUsername.trim();

const linesOf = (text: string): string[] =>
  text
    .split(/[\n,]/)
    .map(line => line.trim())
    .filter(line => line !== '');

export function networkFormFromDraft(draft: NetworkDraft): HttpNetworkForm {
  const username = draft.proxyUsername.trim() || undefined;
  const route = routeFromDraft(draft.route);
  return {
    route,
    proxy:
      draft.usesProxy && !route
        ? {
            url: draft.proxyUrl.trim(),
            username,
            // A password without a user name is of no use, and nothing would show that it is still there.
            hasPassword: hasSavedProxyPassword(draft) && username !== undefined,
            password: username && draft.proxyPassword ? draft.proxyPassword : undefined,
            bypass: linesOf(draft.proxyBypass)
          }
        : undefined,
    verifiesCertificates: draft.verifiesCertificates,
    caFile: draft.caFile,
    clientCertificate: draft.certificateFile
      ? {
          certificateFile: draft.certificateFile,
          keyFile: draft.keyFile,
          hasPassphrase: draft.hasPassphrase,
          passphrase: draft.passphrase || undefined
        }
      : undefined,
    allowsInsecureRedirect: draft.allowsInsecureRedirect
  };
}

/** How many settings differ from the default, for the section's summary. */
export const changedSettings = (draft: NetworkDraft): string | undefined => {
  const changed = [
    draft.route.through ? 'route' : draft.usesProxy && 'proxy',
    !draft.verifiesCertificates && 'unchecked certificates',
    draft.caFile && 'CA file',
    draft.certificateFile && 'client certificate',
    draft.allowsInsecureRedirect && 'redirects to http'
  ].filter(Boolean).length;
  return changed > 0 ? String(changed) : undefined;
};
