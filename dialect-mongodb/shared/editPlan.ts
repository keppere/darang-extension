// ──────────────────────────────────────────────
// editPlan.ts: what the user staged on one document, as one write whose filter matches only the document they saw.
// MongoDB keeps no version number, so the loaded values themselves are the check, and check and write are one operation.
//
// Every plan must run with its `collation` (simple): under a collection's own collation "a" can equal "A", which would
// hide a concurrent change or, for a text `_id`, match another document.
// ──────────────────────────────────────────────

import { bsonByteLength } from './bsonSize';
import { sameMongoValue, writeEjson } from './mongoEjson';
import {
  ENCRYPTED_BINARY_SUBTYPE,
  MONGO_NULL,
  mongoArray,
  mongoObject,
  mongoString,
  objectEntry,
  withEntry,
  withoutEntry,
  type MongoEntry,
  type MongoObject,
  type MongoValue
} from './mongoValue';

export interface MongoEditTarget {
  readonly collection: string;
  readonly collectionKind: 'collection' | 'view' | 'timeseries';
  readonly capped?: boolean;
  /** The shard key's fields (`region`, `address.city`) on a sharded collection. */
  readonly shardKey?: readonly string[];
}

/** A field by its names from the top; a number is a place in an array. */
export type MongoPath = readonly (string | number)[];

export type MongoFieldEdit =
  /** Changes a field, or adds it when its parent has none of that name. */
  | { readonly kind: 'set'; readonly path: MongoPath; readonly value: MongoValue }
  | { readonly kind: 'unset'; readonly path: MongoPath }
  | { readonly kind: 'rename'; readonly path: MongoPath; readonly name: string };

export interface MongoRefusal {
  readonly kind: 'refused';
  readonly reason: string;
}

interface PlannedWrite {
  readonly filter: MongoObject;
  /** The same document by its key alone, to read it again after a conflict: changed, or gone? */
  readonly keyFilter: MongoObject;
  readonly collation: MongoObject;
}

export type MongoUpdatePlan =
  | MongoRefusal
  | { readonly kind: 'unchanged' }
  | (PlannedWrite & { readonly kind: 'update'; readonly update: MongoObject });

export type MongoReplacePlan =
  | MongoRefusal
  | { readonly kind: 'unchanged' }
  | (PlannedWrite & { readonly kind: 'replace'; readonly replacement: MongoObject });

export type MongoDeletePlan =
  | MongoRefusal
  /** `compared` false: too large to check, so the user must confirm a delete by its key alone. */
  | (PlannedWrite & { readonly kind: 'delete'; readonly compared: boolean });

/** What a delete knows of its document: all of it, or only `_id` and the shard key of one too large to load. */
export type MongoDeleteSubject =
  | { readonly kind: 'document'; readonly document: MongoObject }
  | { readonly kind: 'stub'; readonly key: MongoObject };

const MEGABYTE = 1024 * 1024;
/** Together they keep the filter and the new content under the server's 16 MB for one command. */
export const MAX_EDITABLE_BYTES = 4 * MEGABYTE;
export const MAX_EDITED_BYTES = 8 * MEGABYTE;

const SIMPLE_COLLATION = mongoObject([['locale', mongoString('simple')]]);

/** Stops the plan; `planned` turns it into a refusal. */
class Refused extends Error {}

function refuse(reason: string): never {
  throw new Refused(reason);
}

function planned<T>(plan: () => T): T | MongoRefusal {
  try {
    return plan();
  } catch (err) {
    if (err instanceof Refused) return { kind: 'refused', reason: err.message };
    throw err;
  }
}

/** Why documents of this collection cannot be changed or deleted here, or undefined when they can. */
export function collectionEditRefusal(target: MongoEditTarget): string | undefined {
  if (target.collectionKind === 'view') return 'A view is read-only.';
  if (target.collectionKind === 'timeseries') {
    return 'Documents of a time series collection cannot be edited one by one.';
  }
  if (target.collection.startsWith('system.')) return 'System collections are read-only here.';
  if (target.capped) return 'A capped collection only takes new documents.';
  return undefined;
}

/** Why no document can be added to this collection here. A capped one and a time series take new documents. */
export function collectionInsertRefusal(target: MongoEditTarget): string | undefined {
  if (target.collectionKind === 'view') return 'A view is read-only.';
  if (target.collection.startsWith('system.')) return 'System collections are read-only here.';
  return undefined;
}

// ── Plans ──

/** All staged edits of one document, in the order they were made, as one `updateOne`. */
export function planFieldEdits(
  target: MongoEditTarget,
  loaded: MongoObject,
  edits: readonly MongoFieldEdit[]
): MongoUpdatePlan {
  return planned(() => {
    const keyFilter = editableKey(target, loaded);
    checkAddressable(loaded);
    const { edited, touched, renames } = applyEdits(loaded, edits);
    const paths = outermost(touched.map(path => beforeArray(loaded, path)));
    paths.forEach(path => path.forEach(checkName));
    const changes = paths
      .map(path => ({ path, before: valueAt(loaded, path), after: valueAt(edited, path) }))
      .filter(change => !sameMongoValue(change.before, change.after));
    if (changes.length === 0) return { kind: 'unchanged' };
    checkEdited(target, loaded, edited);
    return {
      kind: 'update',
      filter: withCheck(keyFilter, changes.flatMap(pathChecks)),
      keyFilter,
      collation: SIMPLE_COLLATION,
      update: updateFor(changes, renames)
    };
  });
}

/** The whole document rewritten as text, as one `replaceOne`. */
export function planReplacement(
  target: MongoEditTarget,
  loaded: MongoObject,
  replacement: MongoObject
): MongoReplacePlan {
  return planned(() => {
    const keyFilter = editableKey(target, loaded);
    if (sameMongoValue(loaded, replacement)) return { kind: 'unchanged' };
    if (replacement.entries.some(([key]) => key.startsWith('$'))) {
      refuse('MongoDB cannot replace a document that has a top-level field starting with "$".');
    }
    checkEdited(target, loaded, replacement);
    return {
      kind: 'replace',
      filter: withCheck(keyFilter, [wholeDocumentCheck(loaded)]),
      keyFilter,
      collation: SIMPLE_COLLATION,
      replacement
    };
  });
}

export function planDelete(target: MongoEditTarget, subject: MongoDeleteSubject): MongoDeletePlan {
  return planned(() => {
    const refusal = collectionEditRefusal(target);
    if (refusal) refuse(refusal);
    const document = subject.kind === 'document' ? subject.document : subject.key;
    if (subject.kind === 'stub') checkWholeKey(target, document);
    const keyFilter = keyOf(target, document);
    const compared =
      subject.kind === 'document' && bsonByteLength(subject.document) <= MAX_EDITABLE_BYTES;
    return {
      kind: 'delete',
      filter: compared ? withCheck(keyFilter, [wholeDocumentCheck(document)]) : keyFilter,
      keyFilter,
      collation: SIMPLE_COLLATION,
      compared
    };
  });
}

/** The names at the top of a document that hold its `_id` and shard key. */
function keyNames(target: MongoEditTarget): ReadonlySet<string> {
  return new Set(['_id', ...(target.shardKey ?? []).map(field => field.split('.')[0])]);
}

/**
 * What finds this document again: `_id`, and the whole values that hold the shard key. A field the document does not have
 * is null, which is where the server files it, so that a key without the field is known to be incomplete.
 */
export function documentKey(target: MongoEditTarget, document: MongoObject): MongoObject {
  return mongoObject(
    [...keyNames(target)].flatMap((name): MongoEntry[] => {
      const value = objectEntry(document, name);
      if (value) return [[name, value]];
      return name === '_id' ? [] : [[name, MONGO_NULL]];
    })
  );
}

/** A key from before the collection was sharded, or from a page with a projection, would match nothing. */
function checkWholeKey(target: MongoEditTarget, key: MongoObject): void {
  const missing = [...keyNames(target)].find(name => name !== '_id' && !objectEntry(key, name));
  if (missing === undefined) return;
  refuse(
    `The document cannot be found without its field "${missing}", which is part of the shard key. Reload the documents, without a projection, and try again.`
  );
}

/** Finds one document again by its `documentKey`. */
export function planDocumentLookup(
  target: MongoEditTarget,
  key: MongoObject
):
  | MongoRefusal
  | { readonly kind: 'lookup'; readonly filter: MongoObject; readonly collation: MongoObject } {
  return planned(() => {
    checkWholeKey(target, key);
    return { kind: 'lookup', filter: keyOf(target, key), collation: SIMPLE_COLLATION };
  });
}

/** The document with the edits made, whether or not they may be saved. */
export function applyFieldEdits(
  document: MongoObject,
  edits: readonly MongoFieldEdit[]
): MongoObject | MongoRefusal {
  return planned(() => applyEdits(document, edits).edited);
}

// ── Filters ──

function equals(value: MongoValue): MongoObject {
  return mongoObject([['$eq', value]]);
}

/** `_id`, and the shard key where there is one: `_id` alone is unique only within a shard. */
function keyOf(target: MongoEditTarget, document: MongoObject): MongoObject {
  const id = objectEntry(document, '_id');
  if (!id) return refuse('The document has no _id, so it cannot be found again.');
  const entries: MongoEntry[] = [['_id', equals(id)]];
  for (const field of target.shardKey ?? []) {
    // The server files a document without the field under null, and `$eq: null` matches both.
    if (field !== '_id') {
      entries.push([field, equals(valueAt(document, field.split('.')) ?? MONGO_NULL)]);
    }
  }
  return mongoObject(entries);
}

function editableKey(target: MongoEditTarget, loaded: MongoObject): MongoObject {
  const refusal = collectionEditRefusal(target);
  if (refusal) refuse(refusal);
  if (bsonByteLength(loaded) > MAX_EDITABLE_BYTES) {
    refuse('The document is larger than 4 MB and can only be viewed or deleted.');
  }
  return keyOf(target, loaded);
}

function withCheck(keyFilter: MongoObject, checks: readonly MongoValue[]): MongoObject {
  const condition = checks.length === 1 ? checks[0] : operator('$and', ...checks);
  return withEntry(keyFilter, '$expr', condition);
}

function operator(name: string, ...args: readonly MongoValue[]): MongoObject {
  return mongoObject([[name, mongoArray(args)]]);
}

/** `$literal`, since a loaded text such as "$price" would be read as a field. */
function literal(value: MongoValue): MongoObject {
  return mongoObject([['$literal', value]]);
}

function wholeDocumentCheck(loaded: MongoObject): MongoValue {
  return operator('$eq', mongoString('$$ROOT'), literal(loaded));
}

function typeCheck(path: MongoPath, type: string): MongoValue {
  const typeOf = mongoObject([['$type', mongoString(`$${path.join('.')}`)]]);
  return operator('$eq', typeOf, mongoString(type));
}

interface Change {
  readonly path: MongoPath;
  readonly before: MongoValue | undefined;
  readonly after: MongoValue | undefined;
}

/**
 * The path still leads through objects (`$a.b` would also read through an array of them) to the loaded value and its
 * type. The value alone is not enough: `1` equals `1.0`.
 */
function pathChecks({ path, before }: Change): MongoValue[] {
  const parents = path.slice(1).map((_, at) => typeCheck(path.slice(0, at + 1), 'object'));
  if (!before) return [...parents, typeCheck(path, 'missing')];
  return [
    ...parents,
    typeCheck(path, aggregationType(before)),
    operator('$eq', mongoString(`$${path.join('.')}`), literal(before))
  ];
}

/** The name `$type` gives a value in an expression. */
function aggregationType(value: MongoValue): string {
  switch (value.kind) {
    case 'binary':
      return 'binData';
    case 'code':
      return value.scope ? 'javascriptWithScope' : 'javascript';
    default:
      return value.kind;
  }
}

// ── The update ──

interface Rename {
  readonly from: MongoPath;
  readonly to: MongoPath;
}

function updateFor(changes: readonly Change[], renames: readonly Rename[]): MongoObject {
  const byPath = new Map(changes.map(change => [pathKey(change.path), change]));
  const renamed: MongoEntry[] = [];
  for (const { from, to } of renames) {
    const source = byPath.get(pathKey(from));
    const goal = byPath.get(pathKey(to));
    // Only a plain move: a field also changed on the way, or put over another one, is set and unset instead.
    const isMove = source && goal && !source.after && !goal.before;
    if (!isMove || !sameMongoValue(source.before, goal.after)) continue;
    renamed.push([from.join('.'), mongoString(to.join('.'))]);
    byPath.delete(pathKey(from));
    byPath.delete(pathKey(to));
  }
  const rest = [...byPath.values()];
  const set = rest.flatMap(({ path, after }): MongoEntry[] =>
    after ? [[path.join('.'), after]] : []
  );
  const unset = rest.flatMap(({ path, after }): MongoEntry[] =>
    after ? [] : [[path.join('.'), mongoString('')]]
  );
  const operators: [string, MongoEntry[]][] = [
    ['$set', set],
    ['$unset', unset],
    ['$rename', renamed]
  ];
  return mongoObject(
    operators.flatMap(([name, fields]): MongoEntry[] =>
      fields.length > 0 ? [[name, mongoObject(fields)]] : []
    )
  );
}

// ── Paths ──

export function pathKey(path: MongoPath): string {
  return JSON.stringify(path);
}

function pathLabel(path: MongoPath): string {
  return `"${path.join('.')}"`;
}

function childAt(parent: MongoValue | undefined, step: string | number): MongoValue | undefined {
  if (parent?.kind === 'object' && typeof step === 'string') return objectEntry(parent, step);
  return parent?.kind === 'array' && typeof step === 'number' ? parent.items[step] : undefined;
}

export function valueAt(root: MongoValue, path: MongoPath): MongoValue | undefined {
  return path.reduce<MongoValue | undefined>(childAt, root);
}

/** The path up to the outermost array on it, which is saved as a whole. */
function beforeArray(loaded: MongoObject, path: MongoPath): MongoPath {
  const inArray = path.findIndex(
    (_, at) => at > 0 && valueAt(loaded, path.slice(0, at))?.kind === 'array'
  );
  return inArray === -1 ? path : path.slice(0, inArray);
}

/** Without repeats and without paths inside another one: MongoDB refuses an update of both. */
function outermost(paths: readonly MongoPath[]): MongoPath[] {
  const all = new Map(paths.map(path => [pathKey(path), path]));
  return [...all.values()].filter(path =>
    path.every((_, at) => at === 0 || !all.has(pathKey(path.slice(0, at))))
  );
}

// ── Applying the edits to the loaded document ──

interface Applied {
  readonly edited: MongoObject;
  readonly touched: readonly MongoPath[];
  readonly renames: readonly Rename[];
}

function applyEdits(loaded: MongoObject, edits: readonly MongoFieldEdit[]): Applied {
  let edited = loaded;
  const touched: MongoPath[] = [];
  /** Where a renamed field was loaded from, by where it is now. */
  const origins = new Map<string, Rename>();
  for (const edit of edits) {
    edited = applyEdit(edited, edit);
    touched.push(edit.path);
    if (edit.kind !== 'rename') continue;
    const to = [...edit.path.slice(0, -1), edit.name];
    const from = origins.get(pathKey(edit.path))?.from ?? edit.path;
    origins.delete(pathKey(edit.path));
    origins.set(pathKey(to), { from, to });
    touched.push(to);
  }
  return { edited, touched, renames: [...origins.values()] };
}

function applyEdit(document: MongoObject, edit: MongoFieldEdit): MongoObject {
  if (edit.path.length === 0) return refuse('Choose a field to edit.');
  if (edit.kind === 'set') checkName(edit.path[edit.path.length - 1]);
  if (edit.kind === 'rename') checkName(edit.name);
  const result = changeAt(document, edit.path, 0, edit);
  return result.kind === 'object' ? result : refuse('A document stays an object.');
}

function changeAt(
  parent: MongoValue,
  path: MongoPath,
  depth: number,
  edit: MongoFieldEdit
): MongoValue {
  const step = path[depth];
  if (depth < path.length - 1) {
    const child = childAt(parent, step);
    if (!child) return refuse(`${pathLabel(path.slice(0, depth + 1))} is not in the document.`);
    return withChild(parent, step, changeAt(child, path, depth + 1, edit));
  }
  switch (edit.kind) {
    case 'set':
      return withChild(parent, step, edit.value);
    case 'unset':
      return withoutChild(parent, step, path);
    case 'rename':
      return renamedChild(parent, step, edit.name, path);
    default:
      return edit satisfies never;
  }
}

function withChild(parent: MongoValue, step: string | number, value: MongoValue): MongoValue {
  if (parent.kind === 'object' && typeof step === 'string') return withEntry(parent, step, value);
  const fits =
    parent.kind === 'array' &&
    typeof step === 'number' &&
    Number.isInteger(step) &&
    step >= 0 &&
    step <= parent.items.length;
  if (!fits) return refuse(`"${step}" has no place in a value of type ${parent.kind}.`);
  const items = [...parent.items];
  items[step] = value;
  return mongoArray(items);
}

function withoutChild(parent: MongoValue, step: string | number, path: MongoPath): MongoValue {
  if (!childAt(parent, step)) return refuse(`${pathLabel(path)} is not in the document.`);
  if (parent.kind === 'array') return mongoArray(parent.items.filter((_, at) => at !== step));
  return parent.kind === 'object' ? withoutEntry(parent, String(step)) : parent;
}

function renamedChild(
  parent: MongoValue,
  step: string | number,
  name: string,
  path: MongoPath
): MongoValue {
  if (parent.kind !== 'object' || !childAt(parent, step)) {
    return refuse(`${pathLabel(path)} is not a field that can be renamed.`);
  }
  if (name !== step && objectEntry(parent, name))
    return refuse(`There is already a field "${name}".`);
  return mongoObject(parent.entries.map(([key, value]) => [key === step ? name : key, value]));
}

// ── What cannot be edited ──

/** Why a path in an update cannot reach a field of this name. */
function nameProblem(name: string): string | undefined {
  if (name === '') return 'an empty name';
  if (name.includes('.')) return 'a dot in its name';
  if (name.startsWith('$')) return 'a name that starts with "$"';
  return name.includes('\0') ? 'a null character in its name' : undefined;
}

function checkName(name: string | number): void {
  const problem = typeof name === 'string' ? nameProblem(name) : undefined;
  if (problem) refuse(`A field with ${problem} can only be written with "Edit Document as Text…".`);
}

/**
 * Paths must mean one field each in the whole document, or it is edited as text only. A name that starts with "$", such
 * as those of a DBRef, is in the way only of a path through it.
 */
function checkAddressable(value: MongoValue): void {
  if (value.kind === 'array') value.items.forEach(checkAddressable);
  if (value.kind !== 'object') return;
  const names = new Set<string>();
  for (const [name, child] of value.entries) {
    const problem = names.has(name)
      ? 'the same name as another'
      : name.startsWith('$') && !name.includes('.')
        ? undefined
        : nameProblem(name);
    if (problem) {
      refuse(
        `The document has a field with ${problem} ("${name}"). Use "Edit Document as Text…" instead.`
      );
    }
    names.add(name);
    checkAddressable(child);
  }
}

function checkEdited(target: MongoEditTarget, loaded: MongoObject, edited: MongoObject): void {
  if (!sameMongoValue(objectEntry(loaded, '_id'), objectEntry(edited, '_id'))) {
    refuse('_id cannot be changed. Duplicate the document with a new _id instead.');
  }
  for (const field of target.shardKey ?? []) {
    const path = field.split('.');
    if (!sameMongoValue(valueAt(loaded, path), valueAt(edited, path))) {
      refuse(`"${field}" is part of the shard key and cannot be changed here.`);
    }
  }
  if (encryptedFields(loaded) !== encryptedFields(edited)) {
    refuse('Encrypted fields are read-only.');
  }
  if (bsonByteLength(edited) > MAX_EDITED_BYTES) {
    refuse('The document would be larger than 8 MB after the edit.');
  }
}

/** Every encrypted value with its path, as text to compare. `__safeContent__` is the server's index of them. */
function encryptedFields(document: MongoObject): string {
  const found: string[] = [];
  const visit = (value: MongoValue, path: MongoPath): void => {
    if (path[path.length - 1] === '__safeContent__') {
      found.push(pathKey(path), writeEjson(value));
    } else if (value.kind === 'binary' && value.subtype === ENCRYPTED_BINARY_SUBTYPE) {
      found.push(pathKey(path), value.base64);
    } else if (value.kind === 'array') {
      value.items.forEach((item, at) => visit(item, [...path, at]));
    } else if (value.kind === 'object') {
      for (const [key, child] of value.entries) visit(child, [...path, key]);
    }
  };
  visit(document, []);
  return found.sort().join('\n');
}
