import { create } from 'zustand';
import type {
  HttpAuth,
  HttpCollection,
  HttpField,
  HttpRequestItem
} from '@ext/http/shared/collection.types';
import {
  ancestorIds,
  capturedNames,
  editRequest,
  editValues,
  findRequest
} from '@ext/http/shared/collectionEdits';
import {
  credentialOf,
  gateCredential,
  gateHeader,
  gateValue,
  headerField,
  headerToSave,
  ownSignIn,
  setSignIn,
  SIGN_IN_CREDENTIALS,
  signInToSave,
  withCredential,
  valueField,
  valueToSave,
  type CredentialField,
  type Gated,
  type SecretsToSave,
  type SignInCredential
} from '@ext/http/shared/credentialFields';
import { holdsLiteralCredential, isCredentialHeader } from '@ext/http/shared/headers';
import { resolveItemEnvironment, valueNames } from '@ext/http/shared/itemEnvironment';
import { inheritsSignIn } from '@ext/http/shared/signIn';
import { holdsLiteralValue, isNamedAsCredential, secretNamesOf } from '@ext/http/shared/valueRules';
import { hasLiteralText } from '@ext/http/shared/variables';
import { editCollection, getOpenCollection } from '../collections/collections.store';
import { currentItemEnvironment } from '../collections/itemEnvironments';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';
import type { WrittenReferences } from './writtenReferences';
import {
  onHeldFieldsChange,
  readHeldFields,
  storeHeldFields,
  type FieldsByPlace
} from './forgottenCredentials';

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
interface HeldStore {
  held: Readonly<Record<string, HeldCredentials>>;
  /** Fields whose credential was typed before Darang was closed, and is gone. */
  forgotten: FieldsByPlace;
}

const useHeldStore = create<HeldStore>(() => ({ held: {}, forgotten: readHeldFields() }));

const fieldsIn = ({ held, forgotten }: HeldStore, key: string): string[] => [
  ...new Set([...Object.keys(held[key] ?? {}), ...(forgotten[key] ?? [])])
];

useHeldStore.subscribe((now, before) => {
  const places = [now, before].flatMap(state => [
    ...Object.keys(state.held),
    ...Object.keys(state.forgotten)
  ]);
  for (const key of new Set(places)) {
    const fields = fieldsIn(now, key);
    if (fields.join() !== fieldsIn(before, key).join()) storeHeldFields(key, fields);
  }
});

// What was entered again in another window is not missing here either, and must not be stored as missing again.
onHeldFieldsChange(stored =>
  useHeldStore.setState(({ forgotten }) => ({
    forgotten: Object.fromEntries(
      Object.entries(forgotten).map(([key, fields]) => [
        key,
        fields.filter(field => stored[key]?.includes(field))
      ])
    )
  }))
);

const NONE: HeldCredentials = {};
const NO_FIELDS: readonly string[] = [];

const keyOf = ({ collectionId, itemId = '' }: CredentialPlace): string =>
  `${collectionId}/${itemId}`;

export const getHeldCredentials = (place: CredentialPlace): HeldCredentials =>
  useHeldStore.getState().held[keyOf(place)] ?? NONE;

export function useHeldCredentials(place: CredentialPlace): HeldCredentials {
  const key = keyOf(place);
  return useHeldStore(s => s.held[key] ?? NONE);
}

/** The fields of a place whose credential was typed before Darang closed. One that is filled in again is none of them. */
export function useForgottenFields(place: CredentialPlace): readonly string[] {
  const key = keyOf(place);
  return useHeldStore(s => s.forgotten[key] ?? NO_FIELDS);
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

/** The fields were typed in again, or emptied by the user. */
function clearForgotten(place: CredentialPlace, fields: readonly CredentialField[]): void {
  const key = keyOf(place);
  const before = useHeldStore.getState().forgotten[key];
  if (!before?.some(field => fields.some(cleared => cleared === field))) return;
  const left = before.filter(field => !fields.some(cleared => cleared === field));
  useHeldStore.setState(({ forgotten }) => ({ forgotten: { ...forgotten, [key]: left } }));
}

/** Lets go of what was typed into a collection: into all of it, or into `itemIds`. */
export function dropHeldCredentials(collectionId: string, itemIds?: ReadonlySet<string>): void {
  const dropped = itemIds && new Set([...itemIds].map(itemId => keyOf({ collectionId, itemId })));
  const all = keyOf({ collectionId });
  const without = <T>(places: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(
      Object.entries(places).filter(([key]) => !(dropped ? dropped.has(key) : key.startsWith(all)))
    );
  useHeldStore.setState(({ held, forgotten }) => ({
    held: without(held),
    forgotten: without(forgotten)
  }));
}

/** For items that were duplicated, by the ids of their copies: the copies have what was typed too, or miss it as well. */
export function copyHeldCredentials(
  collectionId: string,
  copyIds: ReadonlyMap<string, string>
): void {
  const withCopies = <T>(places: Readonly<Record<string, T>>): Readonly<Record<string, T>> => ({
    ...places,
    ...Object.fromEntries(
      [...copyIds].flatMap(([itemId, copyId]) => {
        const original = places[keyOf({ collectionId, itemId })];
        return original === undefined ? [] : [[keyOf({ collectionId, itemId: copyId }), original]];
      })
    )
  });
  useHeldStore.setState(({ held, forgotten }) => ({
    held: withCopies(held),
    forgotten: withCopies(forgotten)
  }));
}

/** For a request that is put into another collection. */
export function moveHeldCredentials(from: CredentialPlace, to: CredentialPlace): void {
  const credentials = getHeldCredentials(from);
  setHeld(from, NONE);
  setHeld(to, credentials);
  const [fromKey, toKey] = [keyOf(from), keyOf(to)];
  useHeldStore.setState(({ forgotten: { [fromKey]: moved = NO_FIELDS, ...others } }) => ({
    forgotten: { ...others, [toKey]: moved }
  }));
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

export const heldValue = (held: HeldCredentials, { id, value }: HttpField): string | undefined =>
  heldOf(held, valueField(id), value);

/** The headers as they were typed. */
export const shownHeaders = (headers: readonly HttpField[], held: HeldCredentials): HttpField[] =>
  headers.map(header => ({ ...header, value: heldHeader(held, header) ?? header.value }));

/** The request's own values as they were typed. */
export const shownValues = (values: readonly HttpField[], held: HeldCredentials): HttpField[] =>
  values.map(value => ({ ...value, value: heldValue(held, value) ?? value.value }));

/** The headers and own values of a request whose credential was typed and is held back. */
export const heldFieldIds = (
  { request: { headers }, environment }: HttpRequestItem,
  held: HeldCredentials
): ReadonlySet<string> =>
  new Set(
    [
      ...headers.filter(header => heldHeader(held, header) !== undefined),
      ...(environment?.values ?? []).filter(value => heldValue(held, value) !== undefined)
    ].map(({ id }) => id)
  );

interface FieldList {
  /** As they are saved now. */
  savedBefore: readonly HttpField[];
  fieldOf(id: string): CredentialField;
  gate(field: HttpField): Gated<HttpField>;
  /** Whether a credential is what belongs under its name. */
  isCredential(field: HttpField): boolean;
}

/**
 * Takes over a list as the user sees it, and holds back the credentials among what changed. What is held back stays so
 * under any other name, until it is cleared: a name is retyped letter by letter. Once its value is edited under the name
 * of a credential it is judged again, as `Bearer {{token}}` holds none once it is typed out. Answers with what may be saved.
 */
function holdBack(
  place: CredentialPlace,
  next: readonly HttpField[],
  { savedBefore, fieldOf, gate, isCredential }: FieldList
): HttpField[] {
  const held = getHeldCredentials(place);
  const savedById = new Map(savedBefore.map(row => [row.id, row]));
  const nextHeld: Partial<Record<CredentialField, string>> = { ...held };
  for (const { id } of savedBefore) nextHeld[fieldOf(id)] = undefined;

  const saved = next.map(row => {
    const field = fieldOf(row.id);
    const before = savedById.get(row.id);
    const heldBefore = before && heldOf(held, field, before.value);
    const shownValue = heldBefore ?? before?.value;
    if (shownValue !== row.value) clearForgotten(place, [field]);
    if (before?.name === row.name && shownValue === row.value) {
      nextHeld[field] = heldBefore;
      return { ...row, value: before.value };
    }
    const isOnlyRenamed = shownValue === row.value;
    if (
      heldBefore !== undefined &&
      hasLiteralText(row.value) &&
      (isOnlyRenamed || !isCredential(row))
    ) {
      nextHeld[field] = row.value;
      return { ...row, value: '' };
    }
    const gated = gate(row);
    nextHeld[field] = gated.held;
    return gated.saved;
  });
  const isLeft = new Set(next.map(({ id }) => id));
  clearForgotten(
    place,
    savedBefore.flatMap(({ id }) => (isLeft.has(id) ? [] : [fieldOf(id)]))
  );
  setHeld(place, nextHeld);
  return saved;
}

const requestIn = (collectionId: string, requestId: string) => {
  const collection = getOpenCollection(collectionId)?.collection;
  return collection && findRequest(collection, requestId);
};

export function changeHeaders(
  collectionId: string,
  requestId: string,
  headers: readonly HttpField[]
): void {
  const item = requestIn(collectionId, requestId);
  if (!item) return;
  const saved = holdBack({ collectionId, itemId: requestId }, headers, {
    savedBefore: item.request.headers,
    fieldOf: headerField,
    gate: gateHeader,
    isCredential: ({ name }) => isCredentialHeader(name)
  });
  editCollection(collectionId, current =>
    editRequest(current, requestId, before => ({ ...before, headers: saved }))
  );
}

/** The names of the secrets that a place's environment has. */
const secretNamesAt = ({ collectionId, itemId }: CredentialPlace): Set<string> => {
  const { environmentId } = currentItemEnvironment(collectionId, itemId);
  const { environments } = useEnvironmentsStore.getState();
  return secretNamesOf(environments.find(({ id }) => id === environmentId));
};

/** Changes the values a request has of its own. */
export function changeValues(
  collectionId: string,
  requestId: string,
  values: readonly HttpField[]
): void {
  const item = requestIn(collectionId, requestId);
  if (!item) return;
  const place = { collectionId, itemId: requestId };
  const secretNames = secretNamesAt(place);
  const saved = holdBack(place, values, {
    savedBefore: item.environment?.values ?? [],
    fieldOf: valueField,
    gate: value => gateValue(value, secretNames),
    isCredential: value => isNamedAsCredential(value, secretNames)
  });
  editCollection(collectionId, current => editValues(current, requestId, saved));
}

/** Changes everything of a sign-in but its credentials. */
export function changeSignIn({ collectionId, itemId }: CredentialPlace, auth: HttpAuth): void {
  const place = { collectionId, itemId };
  const gone = SIGN_IN_CREDENTIALS.filter(field => credentialOf(auth, field) === undefined);
  const collection = getOpenCollection(collectionId)?.collection;
  const isOtherKind = collection && ownSignIn(collection, itemId)?.kind !== auth.kind;
  clearForgotten(place, isOtherKind ? SIGN_IN_CREDENTIALS : gone);
  setHeld(place, {
    ...getHeldCredentials(place),
    ...Object.fromEntries(gone.map(field => [field, undefined]))
  });
  editCollection(collectionId, current => setSignIn(current, itemId, auth));
}

export function changeCredential(
  place: CredentialPlace,
  auth: HttpAuth,
  text: string,
  field: SignInCredential = 'sign-in'
): void {
  const { saved, held } = gateCredential(text);
  clearForgotten(place, [field]);
  setHeld(place, { ...getHeldCredentials(place), [field]: held });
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
  const secretNames = secretNamesAt(place);
  for (const saved of request?.environment?.values ?? []) {
    const typedValue = heldValue(held, saved);
    const value = { ...saved, value: typedValue ?? saved.value };
    if (typedValue === undefined && !holdsLiteralValue(value, secretNames)) continue;
    unsaved.push({ field: valueField(value.id), text: value.value, ...valueToSave(value) });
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
  const values = findRequest(collection, itemId)?.environment?.values;
  if (values?.some(({ id }) => valueField(id) === field)) {
    return editValues(
      collection,
      itemId,
      values.map(value => (valueField(value.id) === field ? { ...value, value: template } : value))
    );
  }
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
  const held = getHeldCredentials(place);
  return unsavedOf(collection, place, held).find(unsaved => unsaved.field === field)?.text;
}

/** One field, or every one that has something held back. */
type Which = CredentialField | 'held';

function secretsToSave(place: CredentialPlace, which: Which): Unsaved[] {
  const collection = getOpenCollection(place.collectionId)?.collection;
  if (!collection) return [];
  const held = getHeldCredentials(place);
  return unsavedOf(collection, place, held).filter(
    ({ field, secrets }) =>
      secrets.length > 0 && (which === 'held' ? held[field] !== undefined : field === which)
  );
}

async function save(
  place: CredentialPlace,
  environmentId: string,
  which: Which
): Promise<WrittenReferences> {
  const written = new Map<CredentialField, string>();
  const collection = getOpenCollection(place.collectionId)?.collection;
  const unsaved = secretsToSave(place, which);
  if (!collection || unsaved.length === 0) return written;
  const names = await httpApi.addSecrets({
    environmentId,
    secrets: unsaved.flatMap(({ secrets }) => secrets),
    reservedNames: [
      ...collection.variables.map(({ name }) => name),
      ...capturedNames(collection),
      // A value under the name of its own secret would refer to itself.
      ...valueNames(collection)
    ]
  });
  let position = 0;
  for (const { field, text, secrets, template } of unsaved) {
    const own = names.slice(position, (position += secrets.length));
    // Typed over while it was being saved: that text is not this secret.
    if (currentText(place, field) !== text) continue;
    const reference = template(own);
    editCollection(place.collectionId, current => writeTemplate(current, place, field, reference));
    written.set(field, reference);
    setHeld(place, { ...getHeldCredentials(place), [field]: undefined });
  }
  await useEnvironmentsStore.getState().load();
  return written;
}

/** One at a time, so that Enter in a field followed by Send does not make two secrets of one credential. */
let saving: Promise<unknown> = Promise.resolve();

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = saving.then(work);
  saving = result.catch(() => undefined);
  return result;
}

/** Makes the credential in a field a secret of the environment, and leaves a reference to it. */
export const saveCredential = (
  place: CredentialPlace,
  field: CredentialField,
  environmentId: string
): Promise<void> =>
  inTurn(async () => {
    await save(place, environmentId, field);
  });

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

const isSignInTyped = (
  held: Readonly<Record<string, HeldCredentials>>,
  collectionId: string,
  requestId: string
): boolean => {
  const collection = getOpenCollection(collectionId)?.collection;
  return (
    collection !== undefined &&
    placesOf(collectionId, requestId).some(place => {
      const auth = ownSignIn(collection, place.itemId);
      return heldSignIn(held[keyOf(place)] ?? NONE, auth)['sign-in'] !== undefined;
    })
  );
};

/** Whether the credential of the sign-in a request goes with was typed, and is no secret yet. */
export const hasTypedSignIn = (collectionId: string, requestId: string): boolean =>
  isSignInTyped(useHeldStore.getState().held, collectionId, requestId);

export const useHasTypedSignIn = (collectionId: string, requestId: string): boolean =>
  useHeldStore(({ held }) => isSignInTyped(held, collectionId, requestId));

const FORGOTTEN: Record<HttpAuth['kind'], string> = {
  basic: 'password',
  digest: 'password',
  ntlm: 'password',
  bearer: 'token',
  'api-key': 'API key',
  oauth2: 'client secret',
  jwt: 'key',
  aws: 'secret access key',
  oauth1: 'consumer secret',
  none: 'credential',
  inherit: 'credential',
  unsupported: 'credential'
};

/** What of a place was typed and forgotten, and is still empty. */
function forgottenIn(collection: HttpCollection, place: CredentialPlace): string[] {
  const fields = useHeldStore.getState().forgotten[keyOf(place)] ?? NO_FIELDS;
  if (fields.length === 0) return [];
  const isGone = (field: CredentialField, saved: string | undefined): boolean =>
    fields.includes(field) && saved === '' && getHeldCredentials(place)[field] === undefined;
  const auth = ownSignIn(collection, place.itemId);
  const request = place.itemId === undefined ? undefined : findRequest(collection, place.itemId);
  return [
    ...(auth && isGone('sign-in', credentialOf(auth)) ? [FORGOTTEN[auth.kind]] : []),
    ...(isGone('sign-in-token', credentialOf(auth, 'sign-in-token')) ? ['token'] : []),
    ...(request?.request.headers ?? [])
      .filter(({ id, value, enabled }) => enabled !== false && isGone(headerField(id), value))
      .map(({ name }) => `value of the header ${name}`),
    ...(request?.environment?.values ?? [])
      .filter(({ id, value, enabled }) => enabled !== false && isGone(valueField(id), value))
      .map(({ name }) => `value of {{${name.trim()}}}`)
  ];
}

/**
 * Why a request cannot be sent as it was typed: without a word it would go out with an empty password or key.
 */
export function forgottenCredential(collectionId: string, requestId: string): string | undefined {
  const collection = getOpenCollection(collectionId)?.collection;
  if (!collection) return undefined;
  for (const place of placesOf(collectionId, requestId)) {
    const [what] = forgottenIn(collection, place);
    if (what === undefined) continue;
    const where = place.itemId === requestId ? '' : ' where this request takes its sign-in from';
    return `The ${what} that was typed${where} was forgotten when Darang closed. Enter it again.`;
  }
  return undefined;
}

export const NO_ENVIRONMENT_FOR_CREDENTIAL =
  'Choose an environment first. The password, token or key you typed is saved in it before the request is sent.';

/** The environment that a credential held back for a request goes to, by the place that holds it. */
export type CredentialTargets = ReadonlyMap<string, string | undefined>;

type WrittenByPlace = ReadonlyMap<string, WrittenReferences>;

/** What was written that a request is sent with: into itself, or where it takes its sign-in from. */
export const writtenFor = (
  collectionId: string,
  requestId: string,
  written: WrittenByPlace
): WrittenReferences =>
  new Map(
    placesOf(collectionId, requestId).flatMap(place => [...(written.get(keyOf(place)) ?? [])])
  );

/** To be read before the user is asked anything, and handed to `saveHeldCredentials`. */
export function credentialTargets(
  collectionId: string,
  requestId: string,
  outerId: string | undefined
): CredentialTargets {
  const collection = getOpenCollection(collectionId)?.collection;
  if (!collection) return new Map();
  return new Map(
    placesOf(collectionId, requestId)
      .filter(place => secretsToSave(place, 'held').length > 0)
      .map(place => [
        keyOf(place),
        resolveItemEnvironment(collection, place.itemId, outerId).environmentId
      ])
  );
}

/**
 * Saves what a request is about to need, each in the environment of the item that holds it, as long as that is still the
 * one of `agreed`. What the collection was saved with elsewhere is left as it is. Resolves to what was written, by place.
 */
export function saveHeldCredentials(
  collectionId: string,
  requestId: string,
  outerId: string | undefined,
  agreed: CredentialTargets
): Promise<WrittenByPlace> {
  return inTurn(async () => {
    const writtenByPlace = new Map<string, WrittenReferences>();
    for (const place of placesOf(collectionId, requestId)) {
      const collection = getOpenCollection(collectionId)?.collection;
      if (!collection || secretsToSave(place, 'held').length === 0) continue;
      const { environmentId } = resolveItemEnvironment(collection, place.itemId, outerId);
      if (!agreed.has(keyOf(place)) || agreed.get(keyOf(place)) !== environmentId) {
        throw new Error('The request or its environment was changed meanwhile. Send it again.');
      }
      if (environmentId === undefined) throw new Error(NO_ENVIRONMENT_FOR_CREDENTIAL);
      writtenByPlace.set(keyOf(place), await save(place, environmentId, 'held'));
    }
    return writtenByPlace;
  });
}
