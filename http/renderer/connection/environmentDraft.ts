import type { Identity } from '@host/renderer/connectionDialog';
import type { HttpAuth, HttpVariable } from '@ext/http/shared/collection.types';
import {
  SIGN_IN_CREDENTIALS,
  signInToSave,
  withCredential
} from '@ext/http/shared/credentialFields';
import { SecretAllocator } from '@ext/http/shared/transfer/secretAllocator';
import { environmentProblems, type EnvironmentProblem } from '@ext/http/shared/environmentRules';
import type {
  HttpEnvironmentChange,
  HttpEnvironmentSummary,
  HttpSecretChange,
  ProjectLink
} from '@ext/http/shared/environmentSummary';

import type { TypedCredentials } from '../signIn/signInInputs';
import {
  emptyNetworkDraft,
  networkDraftOf,
  networkFormFromDraft,
  type NetworkDraft
} from './networkDraft';

/** A secret in the form. Main keeps a saved one's value, so the form only says that it has one. */
export interface SecretDraft extends HttpSecretChange {
  isSaved: boolean;
}

/** An environment being edited in the connection dialog. */
export interface EnvironmentDraft {
  baseUrl: string;
  variables: HttpVariable[];
  secrets: SecretDraft[];
  removedSecretIds: string[];
  /** One address per line. */
  allowedOrigins: string;
  auth: HttpAuth;
  /** What was typed for the sign-in's credentials. It becomes secrets when the form is saved. */
  typedCredentials: TypedCredentials;
  asksBeforeChanges: boolean;
  network: NetworkDraft;
  /** Files of the saved environment to choose again on this device. */
  unpickedFiles: string[];
}

export function emptyEnvironmentDraft(): EnvironmentDraft {
  return {
    baseUrl: '',
    variables: [],
    secrets: [],
    removedSecretIds: [],
    allowedOrigins: '',
    auth: { kind: 'none' },
    typedCredentials: {},
    asksBeforeChanges: true,
    network: emptyNetworkDraft(),
    unpickedFiles: []
  };
}

export function draftFromEnvironment(environment: HttpEnvironmentSummary): {
  draft: EnvironmentDraft;
  identity: Identity;
} {
  return {
    draft: {
      baseUrl: environment.baseUrl,
      variables: environment.variables,
      secrets: environment.secrets.map(secret => ({ ...secret, isSaved: true })),
      removedSecretIds: [],
      allowedOrigins: environment.allowedOrigins.join('\n'),
      auth: environment.auth ?? { kind: 'none' },
      typedCredentials: {},
      asksBeforeChanges: environment.asksBeforeChanges,
      network: networkDraftOf(environment.network),
      unpickedFiles: environment.unpickedFiles
    },
    identity: {
      name: environment.name,
      environment: environment.environment ?? 'development',
      color: environment.color ?? ''
    }
  };
}

const isBlankVariable = ({ name, value }: HttpVariable): boolean =>
  name.trim() === '' && value === '';
const isBlankSecret = ({ name, value, isSaved }: SecretDraft): boolean =>
  !isSaved && name.trim() === '' && !value;

const originLines = (text: string): string[] =>
  text
    .split(/[\n,]/)
    .map(line => line.trim())
    .filter(line => line !== '');

/** Every problem of the form, also a new secret that has no value yet. Rows left blank are not saved. */
export function draftProblems(draft: EnvironmentDraft): EnvironmentProblem[] {
  const secrets = draft.secrets.filter(secret => !isBlankSecret(secret));
  const withoutValue = secrets.filter(({ isSaved, value }) => !isSaved && !value);
  return [
    ...environmentProblems({
      baseUrl: draft.baseUrl,
      variables: draft.variables.filter(variable => !isBlankVariable(variable)),
      secrets,
      allowedOrigins: originLines(draft.allowedOrigins),
      network: networkFormFromDraft(draft.network)
    }),
    ...withoutValue.map(({ id }): EnvironmentProblem => {
      return { field: 'secrets', entryId: id, entryPart: 'value', message: 'Enter a value.' };
    })
  ];
}

/** The sign-in of the form, with the credentials that were typed into it as more secrets. */
function signInFromDraft({
  auth,
  typedCredentials,
  variables,
  secrets
}: EnvironmentDraft): Pick<HttpEnvironmentChange, 'auth' | 'secrets'> {
  const taken = [...variables, ...secrets].map(({ name }) => name.trim());
  const names = new SecretAllocator(['baseUrl', ...taken]);
  let signIn = auth;
  const added: { id: string; name: string; value: string }[] = [];
  for (const field of SIGN_IN_CREDENTIALS) {
    const typed = typedCredentials[field];
    if (!typed) continue;
    const { secrets: found, template } = signInToSave(auth, typed, field);
    const named = found.map(({ name, value }) => ({
      id: crypto.randomUUID(),
      name: names.allocate(name, value, true),
      value
    }));
    signIn = withCredential(signIn, template(named.map(({ name }) => name)), field);
    added.push(...named);
  }
  return { auth: signIn, secrets: added };
}

/** What to send to main. `id` and `projects` say whether it is a new environment. */
export function changeFromDraft(
  draft: EnvironmentDraft,
  identity: Identity,
  target: { id: string } | { projects?: ProjectLink[] }
): HttpEnvironmentChange {
  const signIn = signInFromDraft(draft);
  return {
    ...target,
    name: identity.name.trim(),
    environment: identity.environment,
    color: identity.color || undefined,
    baseUrl: draft.baseUrl.trim(),
    variables: draft.variables
      .filter(variable => !isBlankVariable(variable))
      .map(variable => ({ ...variable, name: variable.name.trim() })),
    allowedOrigins: originLines(draft.allowedOrigins),
    secrets: [
      ...draft.secrets
        .filter(secret => !isBlankSecret(secret))
        // An emptied field means "keep it": a saved secret is removed with its button.
        .map(({ id, name, value }) => ({ id, name: name.trim(), value: value || undefined })),
      ...signIn.secrets
    ],
    removedSecretIds: draft.removedSecretIds,
    auth: signIn.auth,
    asksBeforeChanges: draft.asksBeforeChanges,
    network: networkFormFromDraft(draft.network)
  };
}
