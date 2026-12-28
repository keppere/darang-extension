// ──────────────────────────────────────────────
// indexChanges.ts: the changes to a collection's indexes that are not saved yet, what each of them is in words and as a
// command, and the order they are saved in.
// ──────────────────────────────────────────────

import {
  indexFormReducer,
  readIndexForm,
  startIndexForm,
  type IndexForm,
  type IndexFormAction,
  type IndexFormStart
} from './indexForm';
import {
  defaultIndexName,
  INDEX_KEY_KINDS,
  indexKeyValue,
  type MongoIndex,
  type MongoIndexKey,
  type MongoNewIndexKey
} from './indexOps';
import { readEjson } from './mongoEjson';
import { readObjectText } from './mongoFilterText';
import { shellKey, shellText } from './mongoShellText';
import type { MongoValue } from './mongoValue';
import {
  EMPTY_SEARCH_INDEX_FORM,
  readSearchIndexForm,
  searchIndexFormOf,
  searchIndexFormReducer,
  type SearchIndexForm,
  type SearchIndexFormAction
} from './searchIndexForm';
import type { MongoSearchIndex } from './searchIndexOps';

export type IndexChangeKind =
  | { readonly kind: 'create'; readonly form: IndexForm }
  | { readonly kind: 'setHidden'; readonly index: string; readonly isHidden: boolean }
  | { readonly kind: 'drop'; readonly index: string }
  | { readonly kind: 'createSearch'; readonly form: SearchIndexForm }
  | {
      readonly kind: 'editSearch';
      readonly index: string;
      readonly form: SearchIndexForm;
      readonly previousEjson: string;
    }
  | { readonly kind: 'dropSearch'; readonly index: string };

export type IndexChange = IndexChangeKind & {
  readonly id: string;
  /** Why the last save left it. */
  readonly problem?: string;
};

export interface IndexChanges {
  readonly list: readonly IndexChange[];
  readonly nextId: number;
  /** The row whose details are open: `rowIdOf` an index, or the id of a new one's change. */
  readonly openId?: string;
  /** The Search indexes are shown, not the ordinary ones. */
  readonly isSearch: boolean;
  /** A save was tried, so what is missing in the forms is said. */
  readonly hasTried: boolean;
  readonly isSaving: boolean;
}

export type IndexChangesAction =
  | { readonly type: 'open'; readonly id: string | undefined }
  | { readonly type: 'showSearch'; readonly isSearch: boolean }
  | { readonly type: 'add'; readonly start?: IndexFormStart }
  | { readonly type: 'duplicate'; readonly index: MongoIndex }
  | { readonly type: 'edit'; readonly id: string; readonly action: IndexFormAction }
  | { readonly type: 'setKeys'; readonly id: string; readonly keys: readonly MongoNewIndexKey[] }
  | { readonly type: 'toggleHidden'; readonly index: MongoIndex }
  | { readonly type: 'toggleDrop'; readonly index: string }
  | { readonly type: 'addSearch' }
  | { readonly type: 'editNewSearch'; readonly id: string; readonly action: SearchIndexFormAction }
  | {
      readonly type: 'editSearch';
      readonly index: MongoSearchIndex;
      readonly definition: string;
    }
  | { readonly type: 'toggleDropSearch'; readonly index: string }
  | { readonly type: 'discard'; readonly id: string }
  | { readonly type: 'discardAll' }
  | { readonly type: 'tried' }
  | { readonly type: 'saving' }
  | { readonly type: 'saved'; readonly id: string }
  | { readonly type: 'failed'; readonly id: string; readonly problem: string }
  | { readonly type: 'saveEnded' };

export const NO_INDEX_CHANGES: IndexChanges = {
  list: [],
  nextId: 1,
  isSearch: false,
  hasTried: false,
  isSaving: false
};

/** Names of the two kinds of index are apart, and from the ids of new ones. */
export const rowIdOf = (name: string) => `index:${name}`;
export const searchRowIdOf = (name: string) => `search:${name}`;

export function indexChangesReducer(state: IndexChanges, action: IndexChangesAction): IndexChanges {
  const { list, nextId } = state;
  const id = `change:${nextId}`;
  /** With `others` in place of the list. */
  const add = (change: IndexChangeKind, others = list): IndexChanges => ({
    ...state,
    list: [...others, { ...change, id }],
    nextId: nextId + 1
  });
  const of = (index: string, ...kinds: IndexChange['kind'][]) =>
    list.filter(
      change => 'index' in change && change.index === index && kinds.includes(change.kind)
    );
  const except = (left: readonly IndexChange[]) => list.filter(change => !left.includes(change));
  const change = (changedId: string, next: (change: IndexChange) => IndexChange): IndexChanges => ({
    ...state,
    list: list.map(item => (item.id === changedId ? next(item) : item))
  });
  const editForm = (formId: string, next: (form: IndexForm) => IndexForm) =>
    change(formId, item =>
      item.kind === 'create' ? { ...item, form: next(item.form), problem: undefined } : item
    );

  switch (action.type) {
    case 'open':
      return { ...state, openId: action.id };
    case 'showSearch':
      return { ...state, isSearch: action.isSearch, openId: undefined };
    case 'add': {
      const added = add({ kind: 'create', form: startIndexForm(action.start) });
      return { ...added, openId: id, isSearch: false };
    }
    case 'duplicate': {
      const form = copiedIndexForm(action.index);
      return form ? { ...add({ kind: 'create', form }), openId: id } : state;
    }
    case 'edit':
      return editForm(action.id, form => indexFormReducer(form, action.action));
    case 'setKeys':
      return editForm(action.id, form => ({
        ...form,
        keys: action.keys.map((key, at) => ({ ...key, id: form.nextId + at })),
        nextId: form.nextId + action.keys.length
      }));
    case 'toggleHidden': {
      const { name, isHidden } = action.index;
      const before = of(name, 'setHidden');
      return before.length > 0
        ? { ...state, list: except(before) }
        : add({ kind: 'setHidden', index: name, isHidden: !isHidden });
    }
    case 'toggleDrop': {
      const { index } = action;
      const before = of(index, 'drop', 'setHidden');
      return before.some(({ kind }) => kind === 'drop')
        ? { ...state, list: except(before) }
        : add({ kind: 'drop', index }, except(before));
    }
    case 'addSearch':
      return { ...add({ kind: 'createSearch', form: EMPTY_SEARCH_INDEX_FORM }), openId: id };
    case 'editNewSearch':
      return change(action.id, item =>
        item.kind === 'createSearch'
          ? { ...item, form: searchIndexFormReducer(item.form, action.action), problem: undefined }
          : item
      );
    case 'editSearch': {
      const { index, definition } = action;
      const { name } = index;
      const before = of(name, 'editSearch');
      const others = except(before);
      const form = searchIndexFormOf(index);
      if (definition === form.definition) return { ...state, list: others };
      // The first edit knows what it started from: the list may have been read again since.
      const [first] = changesOf({ list: before }, 'editSearch');
      const previousEjson = first?.previousEjson ?? index.definitionEjson;
      return add(
        { kind: 'editSearch', index: name, form: { ...form, definition }, previousEjson },
        others
      );
    }
    case 'toggleDropSearch': {
      const { index } = action;
      const before = of(index, 'dropSearch', 'editSearch');
      return before.some(({ kind }) => kind === 'dropSearch')
        ? { ...state, list: except(before) }
        : add({ kind: 'dropSearch', index }, except(before));
    }
    case 'discard':
    case 'saved':
      return { ...state, list: list.filter(item => item.id !== action.id) };
    case 'discardAll':
      return { ...NO_INDEX_CHANGES, nextId, isSearch: state.isSearch };
    case 'tried':
      return { ...state, hasTried: true };
    case 'saving':
      return {
        ...state,
        isSaving: true,
        list: list.map(item => ({ ...item, problem: undefined }))
      };
    case 'failed':
      return change(action.id, item => ({ ...item, problem: action.problem }));
    case 'saveEnded':
      return { ...state, isSaving: false, hasTried: list.length > 0 };
    default:
      return action satisfies never;
  }
}

/** The row a change is shown in. */
export function changeRowId(change: IndexChange): string {
  if (!('index' in change)) return change.id;
  const isSearch = change.kind === 'editSearch' || change.kind === 'dropSearch';
  return isSearch ? searchRowIdOf(change.index) : rowIdOf(change.index);
}

export function changesOf<K extends IndexChange['kind']>(
  { list }: Pick<IndexChanges, 'list'>,
  kind: K
): Extract<IndexChange, { kind: K }>[] {
  return list.filter((change): change is Extract<IndexChange, { kind: K }> => change.kind === kind);
}

// ── Keys as text ──

const KIND_VALUES = new Map(INDEX_KEY_KINDS.map(kind => [String(indexKeyValue(kind)), kind]));

/** `{ "customer.city": 1, total: -1 }` */
export function indexKeysText(keys: readonly MongoNewIndexKey[]): string {
  const named = keys.filter(({ field }) => field.trim() !== '');
  if (named.length === 0) return '';
  const entries = named.map(
    ({ field, kind }) => `${shellKey(field.trim())}: ${JSON.stringify(indexKeyValue(kind))}`
  );
  return `{ ${entries.join(', ')} }`;
}

/** The keys of an index that is there, written the same way. */
export function indexDirectionsText(keys: readonly MongoIndexKey[]): string {
  const entries = keys.map(
    ({ field, direction }) =>
      `${shellKey(field)}: ${Number.isNaN(Number(direction)) ? JSON.stringify(direction) : direction}`
  );
  return `{ ${entries.join(', ')} }`;
}

/** A new index like the one that is there, still without a name; undefined when the form cannot say all of it. */
export function copiedIndexForm(index: MongoIndex): IndexForm | undefined {
  const { keys, isUnique, isSparse, isHidden, expireAfterSeconds, otherOptions } = index;
  const { partialFilterEjson, collationEjson } = index;
  const kinds = keys.map(({ direction }) => KIND_VALUES.get(direction));
  if (otherOptions || kinds.includes(undefined)) return undefined;
  const ejsonText = (ejson: string | undefined) => (ejson ? shellText(readEjson(ejson)) : '');
  const named = keys.map(({ field }, at) => ({ field, kind: kinds[at] ?? 'asc' }));
  return {
    ...startIndexForm({ keys: named, collation: ejsonText(collationEjson) }),
    partialFilter: ejsonText(partialFilterEjson),
    expireAfter: expireAfterSeconds === undefined ? '' : String(expireAfterSeconds),
    isUnique,
    isSparse,
    isHidden
  };
}

export type IndexKeysResult =
  | { readonly ok: true; readonly keys: readonly MongoNewIndexKey[] }
  | { readonly ok: false; readonly problem: string };

const plainKey = (value: MongoValue): string | undefined => {
  if (value.kind === 'string') return value.value;
  return value.kind === 'int' || value.kind === 'double' ? String(Number(value.text)) : undefined;
};

export function readIndexKeys(text: string): IndexKeysResult {
  const typed = readObjectText(text, '{ status: 1, placedAt: -1 }');
  if (!typed.ok) return { ok: false, problem: typed.problem.message };
  const entries = typed.object?.entries ?? [];
  if (entries.length === 0) return { ok: false, problem: 'Every index needs a key' };
  const keys: MongoNewIndexKey[] = [];
  for (const [field, value] of entries) {
    const kind = KIND_VALUES.get(plainKey(value) ?? '');
    if (!kind) {
      const kinds = [...KIND_VALUES.keys()].join(', ');
      return { ok: false, problem: `"${field}" is none of ${kinds}` };
    }
    keys.push({ field, kind });
  }
  return { ok: true, keys };
}

// ── Saving ──

/** Why a change cannot be sent as it is. */
export function changeProblem(change: IndexChange): string | undefined {
  switch (change.kind) {
    case 'create': {
      const typed = readIndexForm(change.form);
      return typed.ok ? undefined : Object.values(typed.problems)[0];
    }
    case 'createSearch':
    case 'editSearch': {
      const typed = readSearchIndexForm(change.form);
      return typed.ok ? undefined : Object.values(typed.problems)[0];
    }
    case 'setHidden':
    case 'drop':
    case 'dropSearch':
      return undefined;
    default:
      return change satisfies never;
  }
}

const newName = ({ name, keys }: IndexForm) =>
  name.trim() || defaultIndexName(keys.map(key => ({ ...key, field: key.field.trim() })));

const keysId = (keys: readonly { field: string; direction: string }[]) =>
  JSON.stringify(keys.map(({ field, direction }) => [field, direction]));

export interface SaveStep {
  readonly change: IndexChange;
  /** The drops this one needs: without them the server would refuse it, or find the old index and build nothing. */
  readonly after: readonly string[];
}

/** New indexes are built before others go, so that queries keep one. Only what is in the way of a new one goes first. */
export function saveSteps(
  changes: Pick<IndexChanges, 'list'>,
  indexes: readonly Pick<MongoIndex, 'name' | 'keys'>[]
): SaveStep[] {
  const drops = changesOf(changes, 'drop');
  const keysOf = new Map(indexes.map(({ name, keys }) => [name, keysId(keys)]));
  const creates = changesOf(changes, 'create').map((change): SaveStep => {
    const { form } = change;
    const id = keysId(
      form.keys.map(({ field, kind }) => ({
        field: field.trim(),
        direction: String(indexKeyValue(kind))
      }))
    );
    const inTheWay = drops.filter(
      ({ index }) => index === newName(form) || keysOf.get(index) === id
    );
    return { change, after: inTheWay.map(drop => drop.id) };
  });
  const first = new Set(creates.flatMap(({ after }) => after));
  const rank = ({ id, kind }: IndexChange) => {
    if (kind === 'create') return 1;
    return first.has(id) ? 0 : 2;
  };
  return changes.list
    .map(change => creates.find(step => step.change === change) ?? { change, after: [] })
    .sort((a, b) => rank(a.change) - rank(b.change));
}

/** A new index that starts deleting documents at once. */
export function deletesAtOnce(change: IndexChange): boolean {
  if (change.kind !== 'create') return false;
  const typed = readIndexForm(change.form);
  return typed.ok && typed.request.expireAfterSeconds === 0;
}

// ── In words, and as commands ──

export function changeTitle(change: IndexChange): string {
  switch (change.kind) {
    case 'create':
      return `New index ${newName(change.form) || 'without keys'}`;
    case 'setHidden':
      return `${change.isHidden ? 'Hide' : 'Unhide'} index ${change.index}`;
    case 'drop':
      return `Drop index ${change.index}`;
    case 'createSearch':
      return `New search index ${change.form.name.trim() || 'without a name'}`;
    case 'editSearch':
      return `New definition for search index ${change.index}`;
    case 'dropSearch':
      return `Drop search index ${change.index}`;
    default:
      return change satisfies never;
  }
}

const NOUNS: readonly { readonly kinds: readonly IndexChange['kind'][]; readonly noun: string }[] =
  [
    { kinds: ['create', 'createSearch'], noun: 'new' },
    { kinds: ['setHidden', 'editSearch'], noun: 'edited' },
    { kinds: ['drop', 'dropSearch'], noun: 'to drop' }
  ];

/** `2 indexes not saved: 1 new, 1 to drop` */
export function changesSummary({ list }: Pick<IndexChanges, 'list'>): string {
  const parts = NOUNS.flatMap(({ kinds, noun }) => {
    const count = list.filter(({ kind }) => kinds.includes(kind)).length;
    return count > 0 ? [`${count} ${noun}`] : [];
  });
  return `${list.length} ${list.length === 1 ? 'index' : 'indexes'} not saved: ${parts.join(', ')}`;
}

export function changeCommand(collection: string, change: IndexChange): string {
  const call = (method: string, ...args: readonly string[]) =>
    `db.getCollection(${JSON.stringify(collection)}).${method}(${args.join(', ')});`;
  const ejsonText = (ejson: string) => shellText(readEjson(ejson));
  const problem = changeProblem(change);
  if (problem) return `// ${changeTitle(change)}: ${problem}`;
  switch (change.kind) {
    case 'create': {
      const typed = readIndexForm(change.form);
      if (!typed.ok) return '';
      const { name, isUnique, isSparse, isHidden, ...rest } = typed.request;
      const options = [
        ...(name ? [`name: ${JSON.stringify(name)}`] : []),
        ...(isUnique ? ['unique: true'] : []),
        ...(isSparse ? ['sparse: true'] : []),
        ...(isHidden ? ['hidden: true'] : []),
        ...(rest.expireAfterSeconds === undefined
          ? []
          : [`expireAfterSeconds: ${rest.expireAfterSeconds}`]),
        ...(rest.partialFilterEjson
          ? [`partialFilterExpression: ${ejsonText(rest.partialFilterEjson)}`]
          : []),
        ...(rest.collationEjson ? [`collation: ${ejsonText(rest.collationEjson)}`] : [])
      ];
      const keys = indexKeysText(typed.request.keys);
      return call('createIndex', keys, ...(options.length ? [`{ ${options.join(', ')} }`] : []));
    }
    case 'setHidden':
      return call(change.isHidden ? 'hideIndex' : 'unhideIndex', JSON.stringify(change.index));
    case 'drop':
      return call('dropIndex', JSON.stringify(change.index));
    case 'createSearch':
    case 'editSearch': {
      const typed = readSearchIndexForm(change.form);
      if (!typed.ok) return '';
      const { index, kind, definitionEjson } = typed.request;
      const name = JSON.stringify(index);
      const definition = ejsonText(definitionEjson);
      return change.kind === 'editSearch'
        ? call('updateSearchIndex', name, definition)
        : call('createSearchIndex', name, JSON.stringify(kind), definition);
    }
    case 'dropSearch':
      return call('dropSearchIndex', JSON.stringify(change.index));
    default:
      return change satisfies never;
  }
}
