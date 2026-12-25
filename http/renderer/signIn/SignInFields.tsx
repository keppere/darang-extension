import type { ReactNode } from 'react';
import type { HttpAuth, HttpOAuth2 } from '@ext/http/shared/collection.types';
import { credentialOf } from '@ext/http/shared/credentialFields';
import { hasLiteralText } from '@ext/http/shared/variables';
import { Input, SegmentedControl, Select } from '@host/renderer/ui';

export interface SignInFieldsProps {
  auth: HttpAuth;
  /** What was typed for the password, token or key, while it is not a secret yet. */
  typedCredential?: string;
  onChange: (auth: HttpAuth) => void;
  /** Takes every change of the password, token or key: it may not go into `auth` as it is. */
  onCredentialChange: (text: string) => void;
  /** What becomes of a typed credential, shown under its field. */
  credentialNote?: ReactNode;
}

interface CredentialInputProps extends Omit<SignInFieldsProps, 'onChange'> {
  label: string;
}

/** A reference is shown as it is, and what is typed out is not. */
function CredentialInput({
  label,
  auth,
  typedCredential,
  onCredentialChange,
  credentialNote
}: CredentialInputProps) {
  const text = typedCredential ?? credentialOf(auth) ?? '';
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        label={label}
        type={hasLiteralText(text) ? 'password' : 'text'}
        autoComplete="off"
        spellCheck={false}
        className="font-mono text-xs"
        placeholder="{{secret}}"
        value={text}
        onChange={event => onCredentialChange(event.target.value)}
      />
      {credentialNote}
    </div>
  );
}

interface TextFieldProps {
  label: string;
  value: string;
  placeholder?: string;
  hint?: string;
  onChange: (value: string) => void;
}

function TextField({ onChange, ...props }: TextFieldProps) {
  return (
    <Input
      {...props}
      autoComplete="off"
      spellCheck={false}
      className="font-mono text-xs"
      onChange={event => onChange(event.target.value)}
    />
  );
}

function OAuthFields({ auth, ...credential }: SignInFieldsProps & { auth: HttpOAuth2 }) {
  const change = (patch: Partial<HttpOAuth2>) => credential.onChange({ ...auth, ...patch });
  const opensBrowser = auth.grant === 'authorization-code';
  return (
    <>
      <SegmentedControl<HttpOAuth2['grant']>
        label="Signs in"
        value={auth.grant}
        options={[
          { value: 'authorization-code', label: 'A person, in the browser' },
          { value: 'client-credentials', label: 'The client itself' }
        ]}
        onChange={grant => change({ grant })}
      />
      {opensBrowser && (
        <TextField
          label="Sign-in address"
          value={auth.authorizationUrl}
          placeholder="https://auth.example.com/authorize"
          onChange={authorizationUrl => change({ authorizationUrl })}
        />
      )}
      <TextField
        label="Token address"
        value={auth.tokenUrl}
        placeholder="https://auth.example.com/token"
        onChange={tokenUrl => change({ tokenUrl })}
      />
      <TextField
        label="Client ID"
        value={auth.clientId}
        onChange={clientId => change({ clientId })}
      />
      <CredentialInput
        label={opensBrowser ? 'Client secret (if there is one)' : 'Client secret'}
        auth={auth}
        {...credential}
      />
      <TextField
        label="Scope"
        value={auth.scope}
        placeholder="read write"
        onChange={scope => change({ scope })}
      />
      <Select
        label="Send the client ID and secret"
        value={auth.clientAuthentication ?? 'header'}
        options={[
          { value: 'header', label: 'As a header' },
          { value: 'body', label: 'In the body' }
        ]}
        onChange={event =>
          change({ clientAuthentication: event.target.value === 'body' ? 'body' : undefined })
        }
      />
      {opensBrowser && (
        <TextField
          label="Redirect address"
          value={auth.redirectUrl ?? ''}
          placeholder="Chosen by Darang"
          hint="Only when the provider needs a fixed one, such as http://127.0.0.1:8080/callback."
          onChange={redirectUrl => change({ redirectUrl: redirectUrl || undefined })}
        />
      )}
    </>
  );
}

/** The fields of one way to sign in: of a request, a folder, a collection or an environment. */
export function SignInFields(props: SignInFieldsProps) {
  const { auth, onChange } = props;
  switch (auth.kind) {
    case 'none':
    case 'inherit':
      return null;
    case 'basic':
      return (
        <>
          <TextField
            label="User name"
            value={auth.username}
            onChange={username => onChange({ ...auth, username })}
          />
          <CredentialInput label="Password" {...props} />
        </>
      );
    case 'bearer':
      return <CredentialInput label="Token" {...props} />;
    case 'api-key':
      return (
        <>
          <SegmentedControl<typeof auth.placement>
            label="Send it as"
            value={auth.placement}
            options={[
              { value: 'header', label: 'A header' },
              { value: 'query', label: 'A URL parameter' }
            ]}
            onChange={placement => onChange({ ...auth, placement })}
          />
          <TextField
            label="Name"
            value={auth.name}
            onChange={name => onChange({ ...auth, name })}
          />
          <CredentialInput label="Key" {...props} />
        </>
      );
    case 'oauth2':
      return <OAuthFields {...props} auth={auth} />;
    case 'unsupported':
      return (
        <p className="text-text-muted text-xs">
          This version of Darang does not know this way to sign in. It is kept as it is until you
          choose another.
        </p>
      );
    default:
      return auth satisfies never;
  }
}
