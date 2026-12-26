import type { HttpAuth, HttpCollection } from '@ext/http/shared/collection.types';
import { signInAbove, type SignInSource } from '@ext/http/shared/signIn';
import { SIGN_IN_LABELS } from './signInKinds';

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
export function inheritedSignIn(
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
