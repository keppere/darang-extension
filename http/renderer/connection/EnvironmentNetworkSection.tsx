import { Note, SectionHeading, type SectionProps } from '@host/renderer/connectionDialog';
import { Button, Input, Toggle } from '@host/renderer/ui';
import { log as rootLog } from '@host/renderer/log';
import { httpApi } from '../http.api';
import type { EnvironmentDraft } from './environmentDraft';
import { EnvironmentRouteFields } from './EnvironmentRouteFields';
import { hasSavedProxyPassword, type NetworkDraft } from './networkDraft';

const log = rootLog.child('http-environment');

interface FileFieldProps {
  label: string;
  path: string | undefined;
  hint: string;
  /** It was picked on another device, or arrived with a synced environment. */
  isUnpicked: boolean;
  onChange: (path: string | undefined) => void;
}

/** A file that is only ever chosen in the system's own dialog: a path written into the form gives no access. */
function FileField({ label, path, hint, isUnpicked, onChange }: FileFieldProps) {
  const pick = () => {
    httpApi.pickFile().then(
      picked => {
        if (picked !== undefined) onChange(picked);
      },
      err => log.error('Asking for a file failed', err)
    );
  };
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <Input
          label={label}
          value={path ?? ''}
          readOnly
          placeholder="None"
          hint={hint}
          error={
            isUnpicked ? 'Choose this file again: it was not picked on this device.' : undefined
          }
          className="font-mono text-xs"
        />
      </div>
      <Button type="button" size="sm" aria-label={`Browse for ${label}`} onClick={pick}>
        Browse…
      </Button>
      {path && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Remove ${label}`}
          onClick={() => onChange(undefined)}
        >
          Remove
        </Button>
      )}
    </div>
  );
}

export function EnvironmentNetworkSection({
  draft,
  patch,
  errors
}: SectionProps<EnvironmentDraft>) {
  const { network, unpickedFiles } = draft;
  const hasRoute = network.route.through !== undefined;
  const usesProxy = network.usesProxy && !hasRoute;
  const change = (next: Partial<NetworkDraft>) => patch({ network: { ...network, ...next } });
  const isUnpicked = (path: string | undefined): boolean =>
    path !== undefined && unpickedFiles.includes(path);
  const pickedFile = (field: 'caFile' | 'keyFile' | 'certificateFile', path: string | undefined) =>
    patch({
      network: {
        ...network,
        [field]: path,
        // The key and the passphrase belong to the file before.
        ...(field === 'certificateFile' && { keyFile: undefined }),
        ...(field !== 'caFile' && { passphrase: undefined, hasPassphrase: false })
      },
      unpickedFiles: unpickedFiles.filter(file => file !== path)
    });
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Route" />
      <EnvironmentRouteFields
        route={network.route}
        errors={errors}
        onChange={route => change({ route: { ...network.route, ...route } })}
      />
      <SectionHeading title="Proxy" />
      <Toggle
        label="Send through a proxy"
        checked={usesProxy}
        disabled={hasRoute}
        onChange={e => change({ usesProxy: e.target.checked })}
      />
      {hasRoute && (
        <span className="field__hint">Not with a route: requests go through one or the other.</span>
      )}
      {usesProxy && (
        <>
          <Input
            label="Proxy address"
            value={network.proxyUrl}
            onChange={e => change({ proxyUrl: e.target.value })}
            placeholder="http://proxy.example.com:8080"
            error={errors.proxyUrl}
            className="font-mono text-xs"
            spellCheck={false}
          />
          <div className="flex gap-2">
            <div className="min-w-0 flex-1">
              <Input
                label="Proxy user name"
                value={network.proxyUsername}
                onChange={e => change({ proxyUsername: e.target.value })}
                autoComplete="off"
              />
            </div>
            <div className="min-w-0 flex-1">
              <Input
                label="Proxy password"
                type="password"
                autoComplete="off"
                value={network.proxyPassword ?? ''}
                onChange={e => change({ proxyPassword: e.target.value || undefined })}
                disabled={network.proxyUsername.trim() === ''}
                placeholder={hasSavedProxyPassword(network) ? 'Saved. Type to replace it.' : ''}
              />
            </div>
          </div>
          <Input
            label="Reach these without the proxy"
            multiline
            rows={3}
            value={network.proxyBypass}
            onChange={e => change({ proxyBypass: e.target.value })}
            placeholder={'localhost\n*.internal.example.com'}
            hint="One host per line. *.example.com includes every name under it."
            className="font-mono text-xs"
            spellCheck={false}
          />
        </>
      )}
      <SectionHeading title="Certificates" />
      <FileField
        label="CA file"
        path={network.caFile}
        hint="Trusted besides the authorities this computer trusts."
        isUnpicked={isUnpicked(network.caFile)}
        onChange={path => pickedFile('caFile', path)}
      />
      <FileField
        label="Client certificate"
        path={network.certificateFile}
        hint="PEM or PKCS #12. It is shown only to servers that may get this environment’s secrets."
        isUnpicked={isUnpicked(network.certificateFile)}
        onChange={path => pickedFile('certificateFile', path)}
      />
      {network.certificateFile && (
        <>
          <FileField
            label="Private key"
            path={network.keyFile}
            hint="Not needed when the certificate file holds it."
            isUnpicked={isUnpicked(network.keyFile)}
            onChange={path => pickedFile('keyFile', path)}
          />
          <Input
            label="Passphrase"
            type="password"
            autoComplete="off"
            value={network.passphrase ?? ''}
            onChange={e => change({ passphrase: e.target.value || undefined })}
            placeholder={network.hasPassphrase ? 'Saved. Type to replace it.' : ''}
          />
        </>
      )}
      <Toggle
        label="Check server certificates"
        checked={network.verifiesCertificates}
        onChange={e => change({ verifiesCertificates: e.target.checked })}
      />
      {!network.verifiesCertificates && (
        <Note>
          Without the check, anyone between this computer and the server can read and change what is
          sent, secrets included.
        </Note>
      )}
      <Toggle
        label="Follow redirects from https to http"
        checked={network.allowsInsecureRedirect}
        onChange={e => change({ allowsInsecureRedirect: e.target.checked })}
      />
    </div>
  );
}
