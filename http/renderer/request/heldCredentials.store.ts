import { create } from 'zustand';
import type { HttpAuth, HttpCollection, HttpField } from '@ext/http/shared/collection.types';
import {
  ancestorIds,
  capturedNames,
  editRequest,
  findRequest
} from '@ext/http/shared/collectionEdits';
import {
  credentialOf,
  gateCredential,
  gateHeader,
  headerField,
  headerToSave,
  ownSignIn,
  setSignIn,
  SIGN_IN_CREDENTIALS,
  signInToSave,
  withCredential,
  type CredentialField,
  type SecretsToSave,
  type SignInCredential
} from '@ext/http/shared/credentialFields';
import { holdsLiteralCredential } from '@ext/http/shared/headers';
import { inheritsSignIn } from '@ext/http/shared/signIn';
import { hasLiteralText } from '@ext/http/shared/variables';
import { editCollection, getOpenCollection } from '../collections/collections.store';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';

/** A request, a folder, or the collection itself without an item. */
export interface CredentialPlace {
  collectionId: string;
  itemId?: string;
}

export type HeldCredentials = Readonly<Partial<Record<CredentialField, string>>>;

/**
 * Credentials that were typed into a collection and are not a secret of an environment yet. They are only in memory:
 * the collection is saved without them, as it is synced and exported as plain text.
 */
const useHeldStore = create<{ held: Readonly<Record<string, HeldCredentials>> }>(() => ({
  held: {}
}));

const NONE: HeldCredentials = {};

const keyOf = ({ collectionId, itemId = '' }: CredentialPlace): string =>
  `${collectionId}/${itemId}`;

const getHeld = (place: CredentialPlace): HeldCredentials =>
  useHeldStore.getState().held[keyOf(place)] ?? NONE;

export function useHeldCredentials(place: CredentialPlace): HeldCredentials {
  const key = keyOf(place);
  return useHeldStore(s => s.held[key] ?? NONE);
}

function setHeld(place: CredentialPlace, credentials: HeldCredentials): void {
  const key = keyOf(place);
  const kept = Object.entries(credentials).filter(([, text]) => text !== undefined);
  useHeldStore.setState(({ held }) => {
    const others = Object.entries(held).filter(([other]) => other !== key);
    return {
      held: Object.fromEntries(
        kept.length === 0 ? others : [...others, [key, Object.fromEntries(kept)]]
      )
    };
  });
}

/** Lets go of what was typed into a collection: into all of it, or into `itemIds`. */
export function dropHeldCredentials(collectionId: string, itemIds?: ReadonlySet<string>): void {
  const dropped = itemIds && new Set([...itemIds].map(itemId => keyOf({ collectionId, itemId })));
  const all = keyOf({ collectionId });
  useHeldStore.setState(({ held }) => ({
    held: Object.fromEntries(
      Object.entries(held).filter(([key]) => !(dropped ? dropped.has(key) : key.startsWith(all)))
    )
  }));
}

/** For a request that is put into another collection. */
export function moveHeldCredentials(from: CredentialPlace, to: CredentialPlace): void {
  const credentials = getHeld(from);
  setHeld(from, NONE);
  setHeld(to, credentials);
}

/**
 * What is held back of a field. Its saved text is empty: one that is not came from another device since, and replaced
 * what was typed here.
 */
const heldOf = (
  held: HeldCredentials,
  field: CredentialField,
  saved: string | undefined
): string | undefined => (saved === '' ? held[field] : undefined);

export const heldHeader = (held: HeldCredentials, { id, value }: HttpField): string | undefined =>
  heldOf(held, headerField(id), value);

export const heldSignIn = (
  held: HeldCredentials,
  auth: HttpAuth | undefined
): Partial<Record<SignInCredential, string>> =>
  Object.fromEntries(
    SIGN_IN_CREDENTIALS.map(field => [field, heldOf(held, field, credentialOf(auth, field))])
  );

/** The headers as they were typed. */
export const shownHeaders = (headers: readonly HttpField[], held: HeldCredentials): HttpField[] =>
  headers.map(header => ({ ...header, value: heldHeader(held, header) ?? header.value }));

/**
 * Takes over the headers as the user sees them, and holds back the credentials among those that changed. What is held
 * back stays so under any name, until it is cleared: a name is retyped letter by letter.
 */
export function changeHeaders(
  collectionId: string,
  requestId: string,
  headers: readonly HttpField[]
): void {
  const collection = getOpenCollection(collectionId)?.collection;
  const request = collection && findRequest(collection, requestId)?.request;
  if (!request) return;
  const place = { collectionId, itemId: requestId };
  const held = getHeld(place);
  const savedById = new Map(request.headers.map(header => [header.id, header]));
  const shownById = new Map(shownHeaders(request.headers, held).map(row => [row.id, row]));
  const nextHeld: Partial<Record<CredentialField, string>> = Object.fromEntries(
    SIGN_IN_CREDENTIALS.map(field => [field, held[field]])
  );

  const saved = headers.map(header => {
    const field = headerField(header.id);
    const before = shownById.get(header.id);
    const savedBefore = savedById.get(header.id);
    const heldBefore = savedBefore && heldHeader(held, savedBefore);
    if (savedBefore && before?.name === header.name && before.value === header.value) {
      nextHeld[field] = heldBefore;
      return { ...header, value: savedBefore.value };
    }
    if (heldBefore !== undefined && hasLiteralText(header.value)) {
      nextHeld[field] = header.value;
      return { ...header, value: '' };
    }
    const gated = gateHeader(header);
    nextHeld[field] = gated.held;
    return gated.saved;
  });
  setHeld(place, nextHeld);
  editCollection(collectionId, current =>
    editRequest(current, requestId, before => ({ ...before, headers: saved }))
  );
}

/** Changes everything of a sign-in but its credentials. */
export function changeSignIn({ collectionId, itemId }: CredentialPlace, auth: HttpAuth): void {
  const place = { collectionId, itemId };
  const gone = SIGN_IN_CREDENTIALS.filter(field => credentialOf(auth, field) === undefined);
  setHeld(place, {
    ...getHeld(place),
    ...Object.fromEntries(gone.map(field => [field, undefined]))
  });
  editCollection(collectionId, collection => setSignIn(collection, itemId, auth));
}

export function changeCredential(
  place: CredentialPlace,
  auth: HttpAuth,
  text: string,
  field: SignInCredential = 'sign-in'
): void {
  const { saved, held } = gateCredential(text);
  setHeld(place, { ...getHeld(place), [field]: held });
  changeSignIn(place, withCredential(auth, saved, field));
}

interface Unsaved extends SecretsToSave {
  field: CredentialField;
  text: string;
}

function unsavedOf(collection: HttpCollection, place: CredentialPlace, held: HeldCredentials) {
  const unsaved: Unsaved[] = [];
  const auth = ownSignIn(collection, place.itemId);
  const typed = heldSignIn(held, auth);
  for (const field of auth ? SIGN_IN_CREDENTIALS : []) {
    const text = typed[field] ?? credentialOf(auth, field);
    if (auth && text !== undefined && hasLiteralText(text)) {
      unsaved.push({ field, text, ...signInToSave(auth, text, field) });
    }
  }
  const request = place.itemId === undefined ? undefined : findRequest(collection, place.itemId);
  for (const saved of request?.request.headers ?? []) {
    const typedHeader = heldHeader(held, saved);
    const header = { ...saved, value: typedHeader ?? saved.value };
    if (typedHeader === undefined && !holdsLiteralCredential(header)) continue;
    unsaved.push({ field: headerField(header.id), text: header.value, ...headerToSave(header) });
  }
  return unsaved;
}

function writeTemplate(
  collection: HttpCollection,
  { itemId }: CredentialPlace,
  field: CredentialField,
  template: string
): HttpCollection {
  const signInField = SIGN_IN_CREDENTIALS.find(known => known === field);
  if (signInField) {
    const auth = ownSignIn(collection, itemId);
    return auth
      ? setSignIn(collection, itemId, withCredential(auth, template, signInField))
      : collection;
  }
  if (itemId === undefined) return collection;
  return editRequest(collection, itemId, request => ({
    ...request,
    headers: request.headers.map(header =>
      headerField(header.id) === field ? { ...header, value: template } : header
    )
  }));
}

/** What a field of a place holds now, held back or saved. */
function currentText(place: CredentialPlace, field: CredentialField): string | undefined {
  const collection = getOpenCollection(place.collectionId)?.collection;
  if (!collection) return undefined;
  const held = getHeld(place);
  return unsavedOf(collection, place, held).find(unsaved => unsaved.field === field)?.text;
}

/** One field, or every one that has something held back. */
type Which = CredentialField | 'held';

function secretsToSave(place: CredentialPlace, which: Which): Unsaved[] {
  const collection = getOpenCollection(place.collectionId)?.collection;
  if (!collection) return [];
  const held = getHeld(place);
  return unsavedOf(collection, place, held).filter(
    ({ field, secrets }) =>
      secrets.length > 0 && (which === 'held' ? held[field] !== undefined : field === which)
  );
}

async function save(place: CredentialPlace, environmentId: string, which: Which) {
  const collection = getOpenCollection(place.collectionId)?.collection;
  const unsaved = secretsToSave(place, which);
  if (!collection || unsaved.length === 0) return;
  const names = await httpApi.addSecrets({
    environmentId,
    secrets: unsaved.flatMap(({ secrets }) => secrets),
    reservedNames: [...collection.variables.map(({ name }) => name), ...capturedNames(collection)]
  });
  let position = 0;
  for (const { field, text, secrets, template } of unsaved) {
    const own = names.slice(position, (position += secrets.length));
    // Typed over while it was being saved: that text is not this secret.
    if (currentText(place, field) !== text) continue;
    editCollection(place.collectionId, current =>
      writeTemplate(current, place, field, template(own))
    );
    setHeld(place, { ...getHeld(place), [field]: undefined });
  }
  await useEnvironmentsStore.getState().load();
}

/** One at a time, so that Enter in a field followed by Send does not make two secrets of one credential. */
let saving: Promise<void> = Promise.resolve();

function inTurn(work: () => Promise<void>): Promise<void> {
  const result = saving.then(work);
  saving = result.catch(() => undefined);
  return result;
}

/** Makes the credential in a field a secret of the environment, and leaves a reference to it. */
export const saveCredential = (
  place: CredentialPlace,
  field: CredentialField,
  environmentId: string
): Promise<void> => inTurn(() => save(place, environmentId, field));

/** Where a request has its credentials from: itself, and what is above it as far as its sign-in is not said yet. */
function placesOf(collectionId: string, requestId: string): CredentialPlace[] {
  const collection = getOpenCollection(collectionId)?.collection;
  if (!collection) return [];
  const places: CredentialPlace[] = [{ collectionId, itemId: requestId }];
  let isSaid = !inheritsSignIn(ownSignIn(collection, requestId));
  for (const itemId of ancestorIds(collection, requestId)) {
    if (isSaid) return places;
    places.push({ collectionId, itemId });
    isSaid = !inheritsSignIn(ownSignIn(collection, itemId));
  }
  return isSaid ? places : [...places, { collectionId }];
}

export const hasHeldCredentials = (collectionId: string, requestId: string): boolean =>
  placesOf(collectionId, requestId).some(place => secretsToSave(place, 'held').length > 0);

/** Saves what a request is about to need. What the collection was saved with elsewhere is left as it is. */
export function saveHeldCredentials(
  collectionId: string,
  requestId: string,
  environmentId: string
): Promise<void> {
  return inTurn(async () => {
    for (const place of placesOf(collectionId, requestId)) await save(place, environmentId, 'held');
  });
}
