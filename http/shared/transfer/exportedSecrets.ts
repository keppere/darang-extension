import type { HttpCollection } from '@ext/http/shared/collection.types';
import { historyTemplate } from '@ext/http/shared/historyTemplate';
import { findLiteralSecrets } from '@ext/http/shared/literalSecrets';
import { hasLiteralText } from '@ext/http/shared/variables';
import { isCredentialName } from './credentialNames';

/** Tokens that say what they are by how they begin, whatever the name of their field: code hosts, clouds, payments, chats, JWTs. */
const KNOWN_TOKEN =
  /(?<![A-Za-z0-9])(?:(?:gh[opsur]_|github_pat_|glpat-|rk_live_|xox[abeoprs]-|AKIA|ASIA|AIza)[\w-]{10}|sk[-_][\w-]{20})|(?<![\w-])eyJ[\w-]{5,}\.eyJ[\w-]{10}/;

export const holdsKnownToken = (text: string): boolean => KNOWN_TOKEN.test(text);

/** Where a collection holds a credential as plain text, in the user's words. Its file is given to other people. */
export function placesOfSecrets(collection: HttpCollection): string[] {
  const literals = new Set(findLiteralSecrets(collection).map(({ itemId }) => itemId));
  const places = literals.has(undefined) ? ['The sign-in of the collection'] : [];
  for (const { name, value } of collection.variables) {
    if (holdsKnownToken(value) || (isCredentialName(name, value) && hasLiteralText(value))) {
      places.push(`The variable "${name}"`);
    }
  }
  for (const item of collection.items) {
    const isFound =
      literals.has(item.id) ||
      (item.kind === 'request' && historyTemplate(item.request).hidden.length > 0) ||
      holdsKnownToken(JSON.stringify(item));
    if (isFound) places.push(item.name || 'Untitled');
  }
  return places;
}
