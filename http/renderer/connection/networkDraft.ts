import type { HttpNetworkForm } from '@ext/http/shared/networkForm';

/** The fields of the Network section. What a switch hides stays filled in until the dialog closes. */
export interface NetworkDraft {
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

export const emptyNetworkDraft = (): NetworkDraft => ({
  usesProxy: false,
  proxyUrl: '',
  proxyUsername: '',
  proxyBypass: '',
  verifiesCertificates: true,
  hasPassphrase: false,
  allowsInsecureRedirect: false
});

export function networkDraftOf({
  proxy,
  clientCertificate,
  verifiesCertificates,
  caFile,
  allowsInsecureRedirect
}: HttpNetworkForm): NetworkDraft {
  return {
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
  return {
    proxy: draft.usesProxy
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
    draft.usesProxy && 'proxy',
    !draft.verifiesCertificates && 'unchecked certificates',
    draft.caFile && 'CA file',
    draft.certificateFile && 'client certificate',
    draft.allowsInsecureRedirect && 'redirects to http'
  ].filter(Boolean).length;
  return changed > 0 ? String(changed) : undefined;
};
