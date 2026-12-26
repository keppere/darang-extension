import type { HttpCollection } from '@ext/http/shared/collection.types';
import { historyTemplate } from '@ext/http/shared/historyTemplate';
import { findLiteralSecrets } from '@ext/http/shared/literalSecrets';
import { hasLiteralText } from '@ext/http/shared/variables';
import { holdsLiteralValue } from '@ext/http/shared/valueRules';
import { holdsKnownToken, isCredentialName } from './credentialNames';

/** A credential written out in a collection. `itemId` is the folder or request it is in, `key` is its own in the collection. */
export interface PlaceOfSecret {
  key: string;
  label: string;
  itemId?: string;
}

/** Where a collection holds a credential as plain text, in the user's words. Its file is given to other people. */
export function findPlacesOfSecrets(collection: HttpCollection): PlaceOfSecret[] {
  const literals = new Set(findLiteralSecrets(collection).map(({ itemId }) => itemId));
  const { variables: _variables, items: _items, ...own } = collection;
  const places: PlaceOfSecret[] =
    literals.has(undefined) || holdsKnownToken(JSON.stringify(own))
      ? [{ key: 'collection', label: 'The sign-in of the collection' }]
      : [];
  for (const { id, name, value } of collection.variables) {
    if (holdsKnownToken(value) || (isCredentialName(name, value) && hasLiteralText(value))) {
      places.push({ key: `variable:${id}`, label: `The variable "${name}"` });
    }
  }
  for (const item of collection.items) {
    const isFound =
      literals.has(item.id) ||
      (item.kind === 'request' &&
        (historyTemplate(item.request).hidden.length > 0 ||
          (item.environment?.values ?? []).some(value => holdsLiteralValue(value, new Set())))) ||
      holdsKnownToken(JSON.stringify(item));
    if (isFound) {
      places.push({ key: `item:${item.id}`, label: item.name || 'Untitled', itemId: item.id });
    }
  }
  return places;
}

export const placesOfSecrets = (collection: HttpCollection): string[] =>
  findPlacesOfSecrets(collection).map(({ label }) => label);
