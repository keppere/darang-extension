// ──────────────────────────────────────────────
// indexForm.ts: the state of the New Index dialog, and the request it makes.
// ──────────────────────────────────────────────

import { readStoredObject, readWholeNumber, type FieldResult } from './formText';
import {
  MAX_EXPIRE_SECONDS,
  type IndexKeyKind,
  type MongoCreateIndexRequest,
  type MongoNewIndexKey
} from './indexOps';

export interface IndexFormKey extends MongoNewIndexKey {
  readonly id: number;
}

/** What is typed into one field each. */
export interface IndexFormTexts {
  readonly name: string;
  readonly expireAfter: string;
  readonly partialFilter: string;
  readonly collation: string;
}

export interface IndexFormFlags {
  readonly isUnique: boolean;
  readonly isSparse: boolean;
  readonly isHidden: boolean;
}

export interface IndexForm extends IndexFormTexts, IndexFormFlags {
  readonly keys: readonly IndexFormKey[];
  readonly nextId: number;
}

export type IndexFormAction =
  | { readonly type: 'addKey' }
  | { readonly type: 'removeKey'; readonly id: number }
  | { readonly type: 'setField'; readonly id: number; readonly field: string }
  | { readonly type: 'setKind'; readonly id: number; readonly kind: IndexKeyKind }
  | { readonly type: 'setText'; readonly field: keyof IndexFormTexts; readonly text: string }
  | { readonly type: 'setFlag'; readonly flag: keyof IndexFormFlags; readonly isOn: boolean };

export const EMPTY_INDEX_FORM: IndexForm = {
  keys: [{ id: 0, field: '', kind: 'asc' }],
  nextId: 1,
  name: '',
  expireAfter: '',
  partialFilter: '',
  collation: '',
  isUnique: false,
  isSparse: false,
  isHidden: false
};

/** What another view knows of an index the user is about to create. */
export interface IndexFormStart {
  readonly keys: readonly MongoNewIndexKey[];
  readonly name?: string;
  /** In shell syntax. */
  readonly collation?: string;
}

export function startIndexForm(start: IndexFormStart | undefined): IndexForm {
  if (!start) return EMPTY_INDEX_FORM;
  const { keys, name = '', collation = '' } = start;
  return {
    ...EMPTY_INDEX_FORM,
    keys: keys.map(({ field, kind }, id) => ({ id, field, kind })),
    nextId: keys.length,
    name,
    collation
  };
}

export function indexFormReducer(form: IndexForm, action: IndexFormAction): IndexForm {
  const changeKey = (id: number, change: Partial<MongoNewIndexKey>): IndexForm => ({
    ...form,
    keys: form.keys.map(key => (key.id === id ? { ...key, ...change } : key))
  });
  switch (action.type) {
    case 'addKey': {
      const key: IndexFormKey = { id: form.nextId, field: '', kind: 'asc' };
      return { ...form, keys: [...form.keys, key], nextId: form.nextId + 1 };
    }
    case 'removeKey':
      return form.keys.length === 1
        ? form
        : { ...form, keys: form.keys.filter(({ id }) => id !== action.id) };
    case 'setField':
      return changeKey(action.id, { field: action.field });
    case 'setKind':
      return changeKey(action.id, { kind: action.kind });
    case 'setText':
      return { ...form, [action.field]: action.text };
    case 'setFlag':
      return { ...form, [action.flag]: action.isOn };
    default:
      return action satisfies never;
  }
}

export type IndexFormProblems = Partial<Record<'keys' | keyof IndexFormTexts, string>>;

export type IndexFormResult =
  | {
      readonly ok: true;
      readonly request: Omit<MongoCreateIndexRequest, 'database' | 'collection'>;
    }
  | { readonly ok: false; readonly problems: IndexFormProblems };

function keysProblem(keys: readonly MongoNewIndexKey[]): string | undefined {
  if (keys.some(({ field }) => field === '')) return 'Every key needs a field';
  const fields = new Set(keys.map(({ field }) => field));
  return fields.size < keys.length ? 'A field can be in the index only once' : undefined;
}

function expiryOf(text: string, keys: readonly MongoNewIndexKey[]): FieldResult<number> {
  const seconds = readWholeNumber(text, 0, MAX_EXPIRE_SECONDS);
  if (!seconds.ok || seconds.value === undefined) return seconds;
  const isOnDates = keys.length === 1 && (keys[0].kind === 'asc' || keys[0].kind === 'desc');
  return isOnDates
    ? seconds
    : { ok: false, problem: 'Documents expire by an index on one field, up or down' };
}

export function readIndexForm(form: IndexForm): IndexFormResult {
  const keys = form.keys.map(({ field, kind }) => ({ field: field.trim(), kind }));
  const expiry = expiryOf(form.expireAfter, keys);
  const partialFilter = readStoredObject(form.partialFilter);
  const collation = readStoredObject(form.collation);
  const keysAre = keysProblem(keys);
  const problems: IndexFormProblems = {
    ...(keysAre && { keys: keysAre }),
    ...(!expiry.ok && { expireAfter: expiry.problem }),
    ...(!partialFilter.ok && { partialFilter: partialFilter.problem }),
    ...(!collation.ok && { collation: collation.problem })
  };
  if (keysAre || !expiry.ok || !partialFilter.ok || !collation.ok) return { ok: false, problems };
  const name = form.name.trim();
  const { isUnique, isSparse, isHidden } = form;
  return {
    ok: true,
    request: {
      keys,
      isUnique,
      isSparse,
      isHidden,
      ...(name && { name }),
      ...(expiry.value !== undefined && { expireAfterSeconds: expiry.value }),
      ...(partialFilter.value !== undefined && { partialFilterEjson: partialFilter.value }),
      ...(collation.value !== undefined && { collationEjson: collation.value })
    }
  };
}
