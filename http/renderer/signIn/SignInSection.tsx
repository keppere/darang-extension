import type { KeyboardEvent } from 'react';
import type { HttpAuth, HttpCollection } from '@ext/http/shared/collection.types';
import { credentialOf, ownSignIn } from '@ext/http/shared/credentialFields';
import { signInAbove } from '@ext/http/shared/signIn';
import { hasLiteralText } from '@ext/http/shared/variables';
import { useEnvironmentsStore } from '../environments.store';
import { CredentialNote } from '../request/CredentialNote';
import {
  changeCredential,
  changeSignIn,
  saveCredentials,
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
  environmentId: string | undefined;
  problem?: string;
}

/** What `inherit` comes down to for an item, and what to call it. */
function inherited(
  collection: HttpCollection,
  itemId: string | undefined,
  environment: { name: string; auth?: HttpAuth } | undefined
): { label: string; auth?: HttpAuth } {
  const above =
    itemId === undefined ? { from: 'environment' as const } : signInAbove(collection, itemId);
  const auth = 'auth' in above ? above.auth : environment?.auth;
  const from =
    above.from === 'collection'
      ? 'the collection'
      : above.from === 'environment'
        ? (environment?.name ?? 'the environment')
        : above.from;
  const kind = auth ? SIGN_IN_LABELS[auth.kind] : environment ? 'none' : undefined;
  return { label: kind ? `As ${from} says (${kind.toLowerCase()})` : `As ${from} says`, auth };
}

/** How a request, a folder or a collection signs in. */
export function SignInSection({ place, collection, environmentId, problem }: SignInSectionProps) {
  const held = useHeldCredentials(place);
  const environment = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId));
  const { itemId } = place;
  const auth: HttpAuth = ownSignIn(collection, itemId) ?? { kind: 'inherit' };
  const above = inherited(collection, itemId, environment);
  const used = auth.kind === 'inherit' ? above.auth : auth;
  const typed = held['sign-in'];
  const isInCollection = typed === undefined && hasLiteralText(credentialOf(auth) ?? '');

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || typed === undefined || environmentId === undefined) return;
    if (event.ctrlKey || event.metaKey) return;
    // A failure leaves the note with its button, which says why when it is used.
    void bestEffort(saveCredentials(place, environmentId), 'save a credential', log);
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
        typedCredential={typed}
        onChange={next => changeSignIn(place, next)}
        onCredentialChange={text => changeCredential(place, auth, text)}
        credentialNote={
          (typed !== undefined || isInCollection) && (
            <CredentialNote place={place} isInCollection={isInCollection} />
          )
        }
      />
      {used?.kind === 'oauth2' && (
        <OAuthStatus
          target={{
            environmentId: environment?.id,
            auth: isFromEnvironment ? undefined : used,
            collectionVariables: collection.variables
          }}
        />
      )}
    </div>
  );
}
