import type { HttpAwsSignature, HttpJwt, HttpOAuth1 } from '@ext/http/shared/collection.types';
import {
  JWT_ALGORITHMS,
  jwtPartProblem,
  OAUTH1_SIGNATURE_METHODS,
  usesSharedSecret
} from '@ext/http/shared/signing';
import { SegmentedControl, Select, Toggle } from '@host/renderer/ui';
import { CredentialInput, TextField, type SignInFieldsProps } from './signInInputs';

export function JwtFields({ auth, ...credential }: SignInFieldsProps & { auth: HttpJwt }) {
  const change = (patch: Partial<HttpJwt>) => credential.onChange({ ...auth, ...patch });
  const isShared = usesSharedSecret(auth.algorithm);
  return (
    <>
      <Select
        label="Algorithm"
        value={auth.algorithm}
        options={JWT_ALGORITHMS.map(value => ({ value, label: value }))}
        onChange={event => {
          const algorithm = JWT_ALGORITHMS.find(known => known === event.target.value);
          if (algorithm) change({ algorithm });
        }}
      />
      <CredentialInput
        label={isShared ? 'Shared secret' : 'Private key (PEM)'}
        auth={auth}
        {...credential}
      />
      {isShared && (
        <Toggle
          label="The secret is written in Base64"
          checked={auth.isKeyBase64 === true}
          onChange={event => change({ isKeyBase64: event.target.checked || undefined })}
        />
      )}
      <TextField
        label="Claims"
        multiline
        rows={5}
        value={auth.claims}
        placeholder={'{ "sub": "user-1" }'}
        hint="A JSON object. It is not encrypted, so keep secrets out of it."
        error={jwtPartProblem(auth.claims, 'claims')}
        onChange={claims => change({ claims })}
      />
      <TextField
        label="Valid for (seconds)"
        isPlain
        value={auth.lifetimeSeconds === undefined ? '' : String(auth.lifetimeSeconds)}
        placeholder="No limit"
        hint="Adds iat and exp to the claims, unless you wrote them."
        onChange={text => {
          const digits = text.replace(/\D/g, '').slice(0, 9);
          change({ lifetimeSeconds: Number(digits) || undefined });
        }}
      />
      <TextField
        label="More header fields"
        value={auth.header ?? ''}
        placeholder={'{ "kid": "key-1" }'}
        error={auth.header === undefined ? undefined : jwtPartProblem(auth.header, 'header')}
        onChange={header => change({ header: header || undefined })}
      />
    </>
  );
}

export function AwsFields({ auth, ...credential }: SignInFieldsProps & { auth: HttpAwsSignature }) {
  const change = (patch: Partial<HttpAwsSignature>) => credential.onChange({ ...auth, ...patch });
  return (
    <>
      <TextField
        label="Access key ID"
        value={auth.accessKeyId}
        onChange={accessKeyId => change({ accessKeyId })}
      />
      <CredentialInput label="Secret access key" auth={auth} {...credential} />
      <CredentialInput
        label="Session token (of a temporary key)"
        field="sign-in-token"
        auth={auth}
        {...credential}
      />
      <TextField
        label="Region"
        value={auth.region}
        placeholder="eu-central-1"
        onChange={region => change({ region })}
      />
      <TextField
        label="Service"
        value={auth.service}
        placeholder="execute-api"
        hint="As in the address: execute-api, s3, lambda, es."
        onChange={service => change({ service })}
      />
    </>
  );
}

export function OAuth1Fields({ auth, ...credential }: SignInFieldsProps & { auth: HttpOAuth1 }) {
  const change = (patch: Partial<HttpOAuth1>) => credential.onChange({ ...auth, ...patch });
  return (
    <>
      <Select
        label="Signature"
        value={auth.signatureMethod}
        options={OAUTH1_SIGNATURE_METHODS.map(value => ({ value, label: value }))}
        onChange={event => {
          const method = OAUTH1_SIGNATURE_METHODS.find(known => known === event.target.value);
          if (method) change({ signatureMethod: method });
        }}
      />
      <TextField
        label="Consumer key"
        value={auth.consumerKey}
        onChange={consumerKey => change({ consumerKey })}
      />
      <CredentialInput
        label={auth.signatureMethod === 'RSA-SHA1' ? 'Private key (PEM)' : 'Consumer secret'}
        auth={auth}
        {...credential}
      />
      <TextField label="Token" value={auth.token} onChange={token => change({ token })} />
      <CredentialInput label="Token secret" field="sign-in-token" auth={auth} {...credential} />
      <SegmentedControl<HttpOAuth1['placement']>
        label="Send it as"
        value={auth.placement}
        options={[
          { value: 'header', label: 'A header' },
          { value: 'query', label: 'URL parameters' }
        ]}
        onChange={placement => change({ placement })}
      />
      {auth.placement === 'header' && (
        <TextField
          label="Realm"
          value={auth.realm ?? ''}
          onChange={realm => change({ realm: realm || undefined })}
        />
      )}
    </>
  );
}
