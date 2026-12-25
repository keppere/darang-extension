import type { HttpAuth } from '@ext/http/shared/collection.types';
import { Select } from '@host/renderer/ui';
import { changeSignInKind, SIGN_IN_KINDS, SIGN_IN_LABELS } from './signInKinds';

export interface SignInKindSelectProps {
  auth: HttpAuth;
  /** Where the sign-in comes from when it is not said here. Left out where nothing is above. */
  inheritLabel?: string;
  onChange: (auth: HttpAuth) => void;
}

export function SignInKindSelect({ auth, inheritLabel, onChange }: SignInKindSelectProps) {
  const kinds =
    inheritLabel === undefined ? SIGN_IN_KINDS : (['inherit', ...SIGN_IN_KINDS] as const);
  return (
    <Select
      label="Sign in with"
      data-testid="http-sign-in-kind"
      value={auth.kind}
      options={[
        ...kinds.map(kind => ({
          value: kind,
          label: kind === 'inherit' ? (inheritLabel ?? '') : SIGN_IN_LABELS[kind]
        })),
        ...(auth.kind === 'unsupported'
          ? [{ value: auth.kind, label: SIGN_IN_LABELS.unsupported, disabled: true }]
          : [])
      ]}
      onChange={event => {
        const kind = kinds.find(candidate => candidate === event.target.value);
        if (kind !== undefined && kind !== auth.kind) onChange(changeSignInKind(auth, kind));
      }}
    />
  );
}
