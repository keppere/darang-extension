import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { MssqlOptions } from '@shared/types/connection.types';
import { Button, Input, Select, Toggle } from '@host/renderer/ui';
import {
  Note,
  OptionalNumberInput,
  Row,
  type CredentialFields,
  type DbDraft,
  type NetworkSectionExtras,
  type SectionProps
} from '@host/renderer/connectionDialog';
import { parseMssqlServer } from '@ext/dialect-mssql/shared/connectionStrings';

type MssqlAuthType = NonNullable<MssqlOptions['authType']>;

const AUTH_OPTIONS: ReadonlyArray<{ value: MssqlAuthType; label: string }> = [
  { value: 'sql', label: 'SQL login' },
  { value: 'ntlm', label: 'Windows domain (NTLM)' },
  { value: 'entra-password', label: 'Microsoft Entra ID (password)' },
  { value: 'entra-service-principal', label: 'Microsoft Entra ID (service principal)' },
  { value: 'entra-interactive', label: 'Microsoft Entra ID (interactive / MFA)' }
];

const AUTH_VALUES = new Set<string>(AUTH_OPTIONS.map(o => o.value));

function isMssqlAuthType(value: string): value is MssqlAuthType {
  return AUTH_VALUES.has(value);
}

function patchMssql(
  draft: DbDraft,
  patch: (change: Partial<DbDraft>) => void,
  next: Partial<MssqlOptions>
) {
  patch({ mssqlOptions: { ...draft.mssqlOptions, ...next } });
}

function mssqlCredentials(draft: DbDraft): CredentialFields {
  const authType = draft.mssqlOptions?.authType;
  if (authType === 'ntlm') {
    return {
      userPlaceholder: 'username',
      userHint: 'User name without domain',
      passwordLabel: 'Account password',
      passwordHint: 'Account password for this Windows domain login.'
    };
  }
  if (authType === 'entra-password') {
    return {
      userPlaceholder: 'user@domain.com',
      userHint: 'Entra ID user principal name'
    };
  }
  if (authType === 'entra-service-principal') {
    return {
      askPasswordLabel: 'Ask for the client secret every time I connect',
      askPasswordHint:
        'Not saved. A client secret typed above is used only to test and to list databases here.'
    };
  }
  return {};
}

function mssqlHostPatch(rawHost: string, draft: DbDraft): Partial<DbDraft> {
  if (!rawHost) return {};
  const parsed = parseMssqlServer(rawHost);
  // Only touch instanceName when the field the user is actually looking at contains
  // a backslash. The host field displays the *stripped* host after the first blur,
  // so re-blurring an already-normalized value (e.g. tabbing through, or clicking
  // back in without retyping anything) must never look like "the user removed
  // \INSTANCE" and silently wipe a previously-set instance name.
  const hasBackslash = rawHost.includes('\\');
  if (
    parsed.host !== rawHost ||
    parsed.port !== undefined ||
    (hasBackslash && parsed.instanceName !== draft.mssqlOptions?.instanceName)
  ) {
    return {
      host: parsed.host,
      port: parsed.port ?? draft.port,
      mssqlOptions: {
        ...draft.mssqlOptions,
        ...(hasBackslash ? { instanceName: parsed.instanceName } : {})
      }
    };
  }
  return {};
}

export function MssqlAuthFields({ draft, patch, errors }: SectionProps<DbDraft>) {
  const [showSecret, setShowSecret] = useState(false);
  const authType = draft.mssqlOptions?.authType ?? 'sql';

  return (
    <>
      <Select
        label="Authentication"
        value={authType}
        onChange={e => {
          if (isMssqlAuthType(e.target.value)) {
            patchMssql(draft, patch, { authType: e.target.value });
          }
        }}
        options={[...AUTH_OPTIONS]}
      />
      {authType === 'ntlm' && (
        <Input
          label="Domain"
          value={draft.mssqlOptions?.domain ?? ''}
          onChange={e => patchMssql(draft, patch, { domain: e.target.value })}
          placeholder="CORP"
          hint="Active Directory / Windows domain name"
        />
      )}
      {authType === 'entra-service-principal' && (
        <Row>
          <div className="flex-1">
            <Input
              label="Tenant ID"
              value={draft.mssqlOptions?.tenantId ?? ''}
              onChange={e => patchMssql(draft, patch, { tenantId: e.target.value })}
              placeholder="00000000-0000-0000-0000-000000000000"
              hint="Directory (tenant) ID from Azure"
              error={errors.tenantId}
            />
          </div>
          <div className="flex-1">
            <Input
              label="Client ID"
              value={draft.mssqlOptions?.clientId ?? ''}
              onChange={e => patchMssql(draft, patch, { clientId: e.target.value })}
              placeholder="00000000-0000-0000-0000-000000000000"
              hint="Application (client) ID from Azure"
              error={errors.clientId}
            />
          </div>
        </Row>
      )}
      {(authType === 'entra-password' || authType === 'entra-interactive') && (
        <Row>
          <div className="flex-1">
            <Input
              label="Tenant ID (optional)"
              value={draft.mssqlOptions?.tenantId ?? ''}
              onChange={e => patchMssql(draft, patch, { tenantId: e.target.value })}
              placeholder="organizations"
              hint="Directory ID. Defaults to organizations"
            />
          </div>
          <div className="flex-1">
            <Input
              label="Client ID (optional)"
              value={draft.mssqlOptions?.clientId ?? ''}
              onChange={e => patchMssql(draft, patch, { clientId: e.target.value })}
              placeholder="Optional"
              hint="Application ID from app registration"
            />
          </div>
        </Row>
      )}
      {authType === 'entra-interactive' && (
        <Note>
          Opens your browser to sign in. If your tenant blocks default clients, use your own app
          registration with redirect URI <code className="text-text-primary">http://localhost</code>
          .
        </Note>
      )}
      {authType === 'entra-service-principal' && (
        <Input
          label="Client secret"
          type={showSecret ? 'text' : 'password'}
          value={draft.password ?? ''}
          onChange={e => patch({ password: e.target.value })}
          placeholder={draft.askPassword ? 'Asked for on connect' : undefined}
          hint="Client secret for this application registration."
          rightIcon={
            <Button
              type="button"
              variant="icon"
              size="sm"
              className="p-0.5"
              title={showSecret ? 'Hide secret' : 'Show secret'}
              onClick={() => setShowSecret(v => !v)}
            >
              {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
            </Button>
          }
        />
      )}
    </>
  );
}

export function MssqlSecurityFields({ draft, patch }: SectionProps<DbDraft>) {
  const sslMode = draft.sslConfig?.mode ?? 'disable';
  return (
    <>
      <Toggle
        label="TDS 8.0 encryption"
        checked={!!draft.mssqlOptions?.strictTds}
        onChange={e => patchMssql(draft, patch, { strictTds: e.target.checked })}
      />
      <span className="field__hint -mt-2">Requires TLS 1.3 and SQL Server 2022+ or Azure SQL.</span>
      {sslMode === 'require' && !draft.mssqlOptions?.strictTds && (
        <Note>
          The server&apos;s certificate won&apos;t be checked. Fine for a trusted network or through
          a tunnel.
        </Note>
      )}
    </>
  );
}

export function MssqlTimeoutField({ draft, patch, errors }: SectionProps<DbDraft>) {
  return (
    <OptionalNumberInput
      label="Request timeout (s)"
      value={draft.mssqlOptions?.requestTimeoutSec}
      onChange={requestTimeoutSec => patchMssql(draft, patch, { requestTimeoutSec })}
      placeholder="No limit"
      hint="Stops a batch you run after this long. The explorer's own queries aren't limited."
      error={errors.requestTimeoutSec}
    />
  );
}

export function MssqlAdvancedFields({ draft, patch }: SectionProps<DbDraft>) {
  return (
    <>
      <Input
        label="Application name"
        value={draft.mssqlOptions?.applicationName ?? ''}
        onChange={e => patchMssql(draft, patch, { applicationName: e.target.value })}
        placeholder="Darang"
        hint="Shown in sys.dm_exec_sessions."
      />
      <Toggle
        label="Read-only intent"
        checked={!!draft.mssqlOptions?.readOnlyIntent}
        onChange={e => patchMssql(draft, patch, { readOnlyIntent: e.target.checked })}
      />
      <span className="field__hint -mt-2">
        Route to a readable secondary in an Always On availability group, when one exists.
      </span>
      <Toggle
        label="Multi-subnet failover"
        checked={!!draft.mssqlOptions?.multiSubnetFailover}
        onChange={e => patchMssql(draft, patch, { multiSubnetFailover: e.target.checked })}
      />
      <span className="field__hint -mt-2">
        Retry every IP the listener resolves to on connect failure — for a multi-subnet Always On
        cluster.
      </span>
    </>
  );
}

/** SQL Server additions to the shared network connection dialog sections. */
export const mssqlNetworkExtras: NetworkSectionExtras = {
  AuthFields: MssqlAuthFields,
  credentials: mssqlCredentials,
  hostPatch: mssqlHostPatch,
  SecurityFields: MssqlSecurityFields,
  TimeoutField: MssqlTimeoutField,
  AdvancedFields: MssqlAdvancedFields
};
