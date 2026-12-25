import { create } from 'zustand';
import type { HttpAuth, HttpCollection, HttpField } from '@ext/http/shared/collection.types';
import { ancestorIds, editRequest, findRequest } from '@ext/http/shared/collectionEdits';
import {
  credentialOf,
  gateCredential,
  gateHeader,
  headerField,
  headerToSave,
  ownSignIn,
  setSignIn,
  signInToSave,
  withCredential,
  type CredentialField,
  type SecretsToSave
} from '@ext/http/shared/credentialFields';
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

/** The headers as they were typed. */
export const shownHeaders = (headers: readonly HttpField[], held: HeldCredentials): HttpField[] =>
  headers.map(header => {
    const value = held[headerField(header.id)];
    return value === undefined ? header : { ...header, value };
  });

/** Takes over the headers as the user sees them, and holds back the credentials among those that changed. */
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
  const nextHeld: Partial<Record<CredentialField, string>> = { 'sign-in': held['sign-in'] };

  const saved = headers.map(header => {
    const field = headerField(header.id);
    const before = shownById.get(header.id);
    if (before?.name === header.name && before.value === header.value) {
      nextHeld[field] = held[field];
      return { ...header, value: savedById.get(header.id)?.value ?? header.value };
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

/** Changes everything of a sign-in but its credential. */
export function changeSignIn({ collectionId, itemId }: CredentialPlace, auth: HttpAuth): void {
  if (credentialOf(auth) === undefined) {
    const place = { collectionId, itemId };
    setHeld(place, { ...getHeld(place), 'sign-in': undefined });
  }
  editCollection(collectionId, collection => setSignIn(collection, itemId, auth));
}

export function changeCredential(place: CredentialPlace, auth: HttpAuth, text: string): void {
  const { saved, held } = gateCredential(text);
  setHeld(place, { ...getHeld(place), 'sign-in': held });
  changeSignIn(place, withCredential(auth, saved));
}

interface Unsaved extends SecretsToSave {
  field: CredentialField;
  text: string;
}

function unsavedOf(collection: HttpCollection, place: CredentialPlace, held: HeldCredentials) {
  const unsaved: Unsaved[] = [];
  const auth = ownSignIn(collection, place.itemId);
  const credential = auth && credentialOf(auth);
  if (auth && credential !== undefined) {
    const text = held['sign-in'] ?? credential;
    if (hasLiteralText(text)) {
      unsaved.push({ field: 'sign-in', text, ...signInToSave(auth, text) });
    }
  }
  const request = place.itemId === undefined ? undefined : findRequest(collection, place.itemId);
  for (const header of shownHeaders(request?.request.headers ?? [], held)) {
    if (gateHeader(header).held === undefined) continue;
    unsaved.push({
      field: headerField(header.id),
      text: header.value,
      ...headerToSave(header)
    });
  }
  return unsaved;
}

/** The credentials of a place that are no secrets: held back ones, and any the collection was saved with elsewhere. */
export const unsavedCredentials = (
  collection: HttpCollection,
  place: CredentialPlace,
  held: HeldCredentials
): CredentialField[] => unsavedOf(collection, place, held).map(({ field }) => field);

function writeTemplate(
  collection: HttpCollection,
  { itemId }: CredentialPlace,
  field: CredentialField,
  template: string
): HttpCollection {
  if (field === 'sign-in') {
    const auth = ownSignIn(collection, itemId);
    return auth ? setSignIn(collection, itemId, withCredential(auth, template)) : collection;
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

async function save(place: CredentialPlace, environmentId: string, onlyHeld: boolean) {
  const collection = getOpenCollection(place.collectionId)?.collection;
  if (!collection) return;
  const held = getHeld(place);
  const unsaved = unsavedOf(collection, place, held).filter(
    ({ field, secrets }) => secrets.length > 0 && (!onlyHeld || held[field] !== undefined)
  );
  if (unsaved.length === 0) return;
  const names = await httpApi.addSecrets({
    environmentId,
    secrets: unsaved.flatMap(({ secrets }) => secrets),
    reservedNames: collection.variables.map(({ name }) => name)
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

/** Makes every credential of a place a secret of the environment, and leaves references to them. */
export const saveCredentials = (place: CredentialPlace, environmentId: string): Promise<void> =>
  inTurn(() => save(place, environmentId, false));

/** Where a request can have a credential from: itself, the folders it is in, and the collection. */
function placesOf(collectionId: string, requestId: string): CredentialPlace[] {
  const collection = getOpenCollection(collectionId)?.collection;
  if (!collection) return [];
  return [
    { collectionId, itemId: requestId },
    ...ancestorIds(collection, requestId).map(itemId => ({ collectionId, itemId })),
    { collectionId }
  ];
}

export const hasHeldCredentials = (collectionId: string, requestId: string): boolean =>
  placesOf(collectionId, requestId).some(place => getHeld(place) !== NONE);

/** Saves what a request is about to need. What the collection was saved with elsewhere is left as it is. */
export function saveHeldCredentials(
  collectionId: string,
  requestId: string,
  environmentId: string
): Promise<void> {
  return inTurn(async () => {
    for (const place of placesOf(collectionId, requestId)) await save(place, environmentId, true);
  });
}
