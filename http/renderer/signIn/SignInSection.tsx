import type { KeyboardEvent } from 'react';
import type { HttpAuth, HttpCollection } from '@ext/http/shared/collection.types';
import { findRequest } from '@ext/http/shared/collectionEdits';
import { credentialOf, ownSignIn, SIGN_IN_CREDENTIALS } from '@ext/http/shared/credentialFields';
import { signInAbove, type SignInSource } from '@ext/http/shared/signIn';
import { hasLiteralText } from '@ext/http/shared/variables';
import { useEnvironmentsStore } from '../environments.store';
import { CredentialNote, ForgottenNote } from '../request/CredentialNote';
import {
  changeCredential,
  changeSignIn,
  heldSignIn,
  saveCredential,
  useForgottenFields,
  useHeldCredentials,
  type CredentialPlace
} from '../request/heldCredentials.store';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';
import { OAuthStatus } from './OAuthStatus';
import { SignInFields } from './SignInFields';
import { SignInKindSelect } from './SignInKindSelect';
import { SIGN_IN_LABELS } from './signInKinds';

const log = rootLog.child('http-sign-in');

export interface SignInSectionProps {
  place: CredentialPlace;
  collection: HttpCollection;
  /** The one that `place` uses. */
  environmentId: string | undefined;
  problem?: string;
}

function nameOf(source: SignInSource, environmentName = 'the environment'): string {
  switch (source.kind) {
    case 'folder':
      return source.name;
    case 'collection':
      return 'the collection';
    case 'environment':
      return environmentName;
    default:
      return source satisfies never;
  }
}

/** What `inherit` comes down to for an item, and what to call it. */
function inherited(
  collection: HttpCollection,
  itemId: string | undefined,
  environment: { name: string; auth?: HttpAuth } | undefined
): { label: string; auth?: HttpAuth } {
  const above: SignInSource =
    itemId === undefined ? { kind: 'environment' } : signInAbove(collection, itemId);
  const auth = above.kind === 'environment' ? environment?.auth : above.auth;
  const from = nameOf(above, environment?.name);
  const kind = auth ? SIGN_IN_LABELS[auth.kind] : environment ? 'none' : undefined;
  return { label: kind ? `As ${from} says (${kind.toLowerCase()})` : `As ${from} says`, auth };
}

/** How a request, a folder or a collection signs in. */
export function SignInSection({ place, collection, environmentId, problem }: SignInSectionProps) {
  const held = useHeldCredentials(place);
  const forgotten = useForgottenFields(place);
  const environment = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId));
  const { itemId } = place;
  const auth: HttpAuth = ownSignIn(collection, itemId) ?? { kind: 'inherit' };
  const above = inherited(collection, itemId, environment);
  const used = auth.kind === 'inherit' ? above.auth : auth;
  const typed = heldSignIn(held, auth);
  const typedFields = SIGN_IN_CREDENTIALS.filter(field => typed[field] !== undefined);

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || typedFields.length === 0 || environmentId === undefined) return;
    if (event.ctrlKey || event.metaKey || !(event.target instanceof HTMLInputElement)) return;
    // A failure leaves the note with its button, which says why when it is used.
    for (const field of typedFields) {
      void bestEffort(saveCredential(place, field, environmentId), 'save a credential', log);
    }
  };
  const isFromEnvironment = auth.kind === 'inherit' && used === environment?.auth;
  return (
    <div className="flex max-w-xl flex-col gap-3" onKeyDown={handleKeyDown}>
      {problem && <p className="text-error text-xs">{problem}</p>}
      <SignInKindSelect
        auth={auth}
        inheritLabel={above.label}
        onChange={next => changeSignIn(place, next)}
      />
      <SignInFields
        auth={auth}
        typed={typed}
        onChange={next => changeSignIn(place, next)}
        onCredentialChange={(field, text) => changeCredential(place, auth, text, field)}
        credentialNote={field => {
          const isEmpty = typed[field] === undefined && credentialOf(auth, field) === '';
          if (isEmpty && forgotten.includes(field)) return <ForgottenNote />;
          const isInCollection =
            typed[field] === undefined && hasLiteralText(credentialOf(auth, field) ?? '');
          return (
            (typed[field] !== undefined || isInCollection) && (
              <CredentialNote place={place} field={field} isInCollection={isInCollection} />
            )
          );
        }}
      />
      {used?.kind === 'oauth2' && (
        <OAuthStatus
          target={{
            environmentId,
            auth: isFromEnvironment ? undefined : used,
            collectionVariables: collection.variables,
            values:
              itemId === undefined
                ? undefined
                : findRequest(collection, itemId)?.environment?.values
          }}
          isSecretUnsaved={typedFields.length > 0}
        />
      )}
    </div>
  );
}
