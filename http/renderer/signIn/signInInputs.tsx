import type { ReactNode } from 'react';
import type { HttpAuth } from '@ext/http/shared/collection.types';
import { credentialOf, type SignInCredential } from '@ext/http/shared/credentialFields';
import { hasLiteralText } from '@ext/http/shared/variables';
import { Input } from '@host/renderer/ui';
import { VariableInput } from '../request/VariableInput';

/** What was typed for the credentials of a sign-in, while they are no secrets yet. */
export type TypedCredentials = Readonly<Partial<Record<SignInCredential, string>>>;

export interface SignInFieldsProps {
  auth: HttpAuth;
  typed?: TypedCredentials;
  onChange: (auth: HttpAuth) => void;
  /** Takes every change of the password, token or key: it may not go into `auth` as it is. */
  onCredentialChange: (field: SignInCredential, text: string) => void;
  /** What becomes of a typed credential, shown under its field. */
  credentialNote?: (field: SignInCredential) => ReactNode;
}

export interface CredentialInputProps extends Omit<SignInFieldsProps, 'onChange'> {
  label: string;
  field?: SignInCredential;
}

/** A reference is shown as it is, and what is typed out is not. */
export function CredentialInput({
  label,
  field = 'sign-in',
  auth,
  typed,
  onCredentialChange,
  credentialNote
}: CredentialInputProps) {
  const text = typed?.[field] ?? credentialOf(auth, field) ?? '';
  return (
    <div className="flex flex-col gap-1.5">
      <VariableInput
        label={label}
        replacedAt={() => ({ start: 0, end: text.length })}
        type={hasLiteralText(text) ? 'password' : 'text'}
        autoComplete="off"
        spellCheck={false}
        className="font-mono text-xs"
        placeholder="{{secret}}"
        value={text}
        onText={next => onCredentialChange(field, next)}
      />
      {credentialNote?.(field)}
    </div>
  );
}

export interface TextFieldProps {
  label: string;
  value: string;
  placeholder?: string;
  hint?: string;
  /** Shown in place of the hint. */
  error?: string;
  multiline?: boolean;
  rows?: number;
  /** It is used as it is written, and no variable is filled in. */
  isPlain?: boolean;
  /** A secret would be refused here. */
  refusesSecrets?: boolean;
  onChange: (value: string) => void;
}

export function TextField({ onChange, isPlain = false, refusesSecrets, ...props }: TextFieldProps) {
  const box = {
    ...props,
    autoComplete: 'off',
    spellCheck: false,
    className: 'font-mono text-xs'
  };
  return isPlain ? (
    <Input {...box} onChange={event => onChange(event.target.value)} />
  ) : (
    <VariableInput {...box} refusesSecrets={refusesSecrets} onText={onChange} />
  );
}
