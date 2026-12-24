// ──────────────────────────────────────────────
// stagedEdits.ts: the changes made in a Documents tab and not saved yet, as a pure reducer. A document is known by its
// `_id` and shard key, not by its place on a page, so its changes outlive paging, another view and a failed save.
//
// Each change is a step on top of the document as it was loaded. Undoing one step also undoes the later ones that build
// on it; what is left is applied again.
// ──────────────────────────────────────────────

import {
  applyFieldEdits,
  pathKey,
  planDelete,
  planFieldEdits,
  planReplacement,
  valueAt,
  type MongoDeletePlan,
  type MongoEditTarget,
  type MongoFieldEdit,
  type MongoPath,
  type MongoRefusal,
  type MongoReplacePlan,
  type MongoUpdatePlan
} from './editPlan';
import { sameMongoValue, writeEjson } from './mongoEjson';
import {
  MONGO_NULL,
  mongoObject,
  objectEntry,
  type MongoEntry,
  type MongoObject,
  type MongoValue
} from './mongoValue';
import type { MongoWriteOutcome } from './ops';

/** The whole document written as text, or one of the field edits. */
export type DocumentStep =
  { readonly kind: 'replace'; readonly document: MongoObject } | MongoFieldEdit;

export type StagedOrigin =
  | { readonly kind: 'loaded'; readonly document: MongoObject }
  /** Only its key was loaded, so it can only be deleted. */
  | { readonly kind: 'stub'; readonly key: MongoObject }
  | { readonly kind: 'new' };

export interface StagedStep {
  /** Counts up over all documents: the highest is the last change made. */
  readonly seq: number;
  readonly step: DocumentStep;
  /** What it reaches: a step that overlaps an earlier one depends on it. */
  readonly touched: readonly MongoPath[];
}

/** Why a document is still here after a save. */
export type UnsavedOutcome =
  | Exclude<MongoWriteOutcome, { kind: 'done' | 'unchanged' | 'conflict' }>
  | { readonly kind: 'conflict'; readonly current: MongoObject };

export type SaveOutcome = UnsavedOutcome | { readonly kind: 'done' | 'unchanged' };

export interface StagedDocument {
  readonly id: string;
  readonly origin: StagedOrigin;
  readonly steps: readonly StagedStep[];
  /** The document with its steps applied; of a stub, its key. */
  readonly current: MongoObject;
  /** Set when the document is to be deleted. Its steps wait, in case that is undone. */
  readonly deletedAt?: number;
  readonly outcome?: UnsavedOutcome;
}

export interface StagedState {
  readonly documents: readonly StagedDocument[];
  readonly lastSeq: number;
  /** Nothing can be staged or undone while a save runs. */
  readonly isSaving: boolean;
  /** Why the last change was not staged. */
  readonly refusal?: string;
}

export const NO_STAGED_EDITS: StagedState = { documents: [], lastSeq: 0, isSaving: false };

/** The document a change is made to: as it was loaded, or the staged one with this id. */
export interface StageSubject {
  readonly id: string;
  readonly origin: StagedOrigin;
}

export type StagedAction =
  | {
      readonly type: 'change';
      readonly target: MongoEditTarget;
      readonly subject: StageSubject;
      readonly step: DocumentStep;
    }
  | { readonly type: 'add'; readonly document: MongoObject }
  | {
      readonly type: 'delete';
      readonly target: MongoEditTarget;
      readonly subjects: readonly StageSubject[];
    }
  | { readonly type: 'undo'; readonly id: string; readonly seq: number }
  | { readonly type: 'undoLast' | 'discardAll' | 'saveStarted' | 'saveEnded' | 'clearRefusal' }
  | { readonly type: 'discard'; readonly id: string }
  | { readonly type: 'refuse'; readonly reason: string }
  /** `undefined` takes the outcome of the last save away. */
  | {
      readonly type: 'settle';
      readonly id: string;
      readonly outcome: SaveOutcome | undefined;
    };

export function stagedReducer(state: StagedState, action: StagedAction): StagedState {
  if (state.isSaving && action.type !== 'settle' && action.type !== 'saveEnded') return state;
  switch (action.type) {
    case 'change':
      return change(state, action);
    case 'add':
      return add(state, action.document);
    case 'delete':
      return action.subjects.reduce(
        (next, subject) => remove(next, action.target, subject),
        withoutRefusal(state)
      );
    case 'undo':
      return undo(withoutRefusal(state), action.id, action.seq);
    case 'undoLast': {
      const last = lastChange(state.documents);
      return last ? undo(withoutRefusal(state), last.id, last.seq) : state;
    }
    case 'discard':
      return withoutDocument(withoutRefusal(state), action.id);
    case 'discardAll':
      return { ...NO_STAGED_EDITS, lastSeq: state.lastSeq };
    case 'refuse':
      return { ...state, refusal: action.reason };
    case 'clearRefusal':
      return state.refusal === undefined ? state : withoutRefusal(state);
    case 'saveStarted':
      return { ...withoutRefusal(state), isSaving: true };
    case 'saveEnded':
      return state.isSaving ? { ...state, isSaving: false } : state;
    case 'settle':
      return settle(state, action.id, action.outcome);
    default:
      return action satisfies never;
  }
}

function withoutRefusal(state: StagedState): StagedState {
  return { ...state, refusal: undefined };
}

function withoutDocument(state: StagedState, id: string): StagedState {
  return { ...state, documents: state.documents.filter(document => document.id !== id) };
}

/** In its place when it is there, at the end when it is not. */
function withDocument(state: StagedState, document: StagedDocument): StagedState {
  const isKnown = state.documents.some(({ id }) => id === document.id);
  return {
    ...state,
    documents: isKnown
      ? state.documents.map(old => (old.id === document.id ? document : old))
      : [...state.documents, document]
  };
}

export function stagedDocument(state: StagedState, id: string): StagedDocument | undefined {
  return state.documents.find(document => document.id === id);
}

// ── Which document ──

/** `_id` and the shard key's values: `_id` alone is unique only within a shard. Undefined without an `_id`. */
export function documentId(target: MongoEditTarget, document: MongoObject): string | undefined {
  const id = objectEntry(document, '_id');
  if (!id) return undefined;
  const shardValues = (target.shardKey ?? []).map(
    field => valueAt(document, field.split('.')) ?? MONGO_NULL
  );
  return JSON.stringify([id, ...shardValues].map(writeEjson));
}

/** What finds the document again: `_id` and the whole top-level fields the shard key is in. */
export function documentKey(target: MongoEditTarget, document: MongoObject): MongoObject {
  const names = new Set(['_id', ...(target.shardKey ?? []).map(field => field.split('.')[0])]);
  return mongoObject(
    [...names].flatMap((name): MongoEntry[] => {
      const value = objectEntry(document, name);
      return value ? [[name, value]] : [];
    })
  );
}

// ── Making a change ──

function change(
  state: StagedState,
  { target, subject, step }: Extract<StagedAction, { type: 'change' }>
): StagedState {
  const seq = state.lastSeq + 1;
  const changed = withStep(stagedDocument(state, subject.id) ?? unchanged(subject), step, seq);
  if (changed.kind === 'refused') return { ...state, refusal: changed.reason };
  const plan = planStaged(target, changed.staged);
  if (plan.kind === 'refused') return { ...state, refusal: plan.reason };
  const next = { ...withoutRefusal(state), lastSeq: seq };
  // Changed back to what was loaded: there is nothing left to save.
  if (plan.kind === 'unchanged') return withoutDocument(next, subject.id);
  return withDocument(next, changed.staged);
}

function unchanged({ id, origin }: StageSubject): StagedDocument {
  return { id, origin, steps: [], current: originalDocument(origin) };
}

function originalDocument(origin: StagedOrigin): MongoObject {
  switch (origin.kind) {
    case 'loaded':
      return origin.document;
    case 'stub':
      return origin.key;
    case 'new':
      return mongoObject();
    default:
      return origin satisfies never;
  }
}

function withStep(
  staged: StagedDocument,
  step: DocumentStep,
  seq: number
): MongoRefusal | { readonly kind: 'staged'; readonly staged: StagedDocument } {
  if (staged.deletedAt !== undefined) {
    return { kind: 'refused', reason: 'The document is marked for deletion. Undo that first.' };
  }
  if (staged.origin.kind === 'stub') {
    return { kind: 'refused', reason: 'The document is not loaded yet. Load it to edit it.' };
  }
  const current = applyStep(staged.current, step);
  if (current.kind === 'refused') return current;
  const added: StagedStep = { seq, step, touched: touchedBy(staged.current, step) };
  const last = staged.steps.filter(other => overlaps(other.touched, added.touched)).at(-1);
  // Typing a second value over the first is still one change.
  const steps =
    last && isSamePlace(last.step, step)
      ? staged.steps.map(other => (other === last ? { ...last, seq, step } : other))
      : [...staged.steps, added];
  return { kind: 'staged', staged: { ...staged, steps, current, outcome: undefined } };
}

function applyStep(document: MongoObject, step: DocumentStep): MongoObject | MongoRefusal {
  return step.kind === 'replace' ? step.document : applyFieldEdits(document, [step]);
}

function isSamePlace(left: DocumentStep, right: DocumentStep): boolean {
  if (left.kind === 'replace' || right.kind === 'replace') return left.kind === right.kind;
  return left.kind === 'set' && right.kind === 'set' && pathKey(left.path) === pathKey(right.path);
}

/** Adding or removing an array item moves the others or their end, so it reaches the whole array. */
function touchedBy(before: MongoObject, step: DocumentStep): MongoPath[] {
  if (step.kind === 'replace') return [[]];
  const { path } = step;
  const parentPath = path.slice(0, -1);
  if (step.kind === 'rename') return [path, [...parentPath, step.name]];
  const changesLength =
    valueAt(before, parentPath)?.kind === 'array' &&
    (step.kind === 'unset' || !valueAt(before, path));
  return [changesLength ? parentPath : path];
}

/** One of the paths leads to, or lies inside, one of the others. */
function overlaps(left: readonly MongoPath[], right: readonly MongoPath[]): boolean {
  return left.some(a =>
    right.some(b => a.slice(0, b.length).every((name, depth) => name === b[depth]))
  );
}

function add(state: StagedState, document: MongoObject): StagedState {
  const problem = newDocumentProblem(document);
  if (problem) return { ...state, refusal: problem };
  const seq = state.lastSeq + 1;
  const step: StagedStep = { seq, step: { kind: 'replace', document }, touched: [[]] };
  return withDocument(
    { ...withoutRefusal(state), lastSeq: seq },
    { id: `new-${seq}`, origin: { kind: 'new' }, steps: [step], current: document }
  );
}

function remove(state: StagedState, target: MongoEditTarget, subject: StageSubject): StagedState {
  if (subject.origin.kind === 'new') return withoutDocument(state, subject.id);
  const staged = stagedDocument(state, subject.id) ?? unchanged(subject);
  if (staged.deletedAt !== undefined) return state;
  const seq = state.lastSeq + 1;
  const deleted = { ...staged, deletedAt: seq, outcome: undefined };
  const plan = planStaged(target, deleted);
  if (plan.kind === 'refused') return { ...state, refusal: plan.reason };
  return withDocument({ ...state, lastSeq: seq }, deleted);
}

// ── Undoing ──

interface ChangeRef {
  readonly id: string;
  readonly seq: number;
}

function lastChange(documents: readonly StagedDocument[]): ChangeRef | undefined {
  const last = documents.map(({ id, steps, deletedAt }): ChangeRef => {
    return { id, seq: Math.max(deletedAt ?? 0, ...steps.map(step => step.seq)) };
  });
  return last.sort((a, b) => b.seq - a.seq)[0];
}

/** The step and the later ones that build on it. */
export function undoneWith({ steps }: StagedDocument, seq: number): readonly StagedStep[] {
  const undone: StagedStep[] = [];
  for (const step of steps) {
    const buildsOnUndone = undone.some(({ touched }) => overlaps(touched, step.touched));
    if (step.seq === seq || buildsOnUndone) undone.push(step);
  }
  return undone;
}

function undo(state: StagedState, id: string, seq: number): StagedState {
  const staged = stagedDocument(state, id);
  if (!staged) return state;
  if (staged.deletedAt === seq) {
    if (staged.steps.length === 0) return withoutDocument(state, id);
    return withDocument(state, { ...staged, deletedAt: undefined, outcome: undefined });
  }
  const undone = undoneWith(staged, seq);
  if (undone.length === 0) return state;
  const steps = staged.steps.filter(step => !undone.includes(step));
  if (steps.length === 0 && staged.deletedAt === undefined) return withoutDocument(state, id);
  let current = originalDocument(staged.origin);
  for (const { step } of steps) {
    const next = applyStep(current, step);
    if (next.kind === 'refused') return { ...state, refusal: next.reason };
    current = next;
  }
  return withDocument(state, { ...staged, steps, current, outcome: undefined });
}

// ── After a save ──

function settle(state: StagedState, id: string, outcome: SaveOutcome | undefined): StagedState {
  const staged = stagedDocument(state, id);
  if (!staged) return state;
  if (!outcome || isUnsaved(outcome)) return withDocument(state, { ...staged, outcome });
  return withoutDocument(state, id);
}

function isUnsaved(outcome: SaveOutcome): outcome is UnsavedOutcome {
  return outcome.kind !== 'done' && outcome.kind !== 'unchanged';
}

export type UnknownWrite =
  | { readonly kind: 'written' }
  | { readonly kind: 'notWritten' }
  | { readonly kind: 'conflict'; readonly current: MongoObject }
  | { readonly kind: 'gone' };

/** What became of a write whose answer never came, from what is in the collection now. */
export function resolveUnknown(
  { origin, current, deletedAt }: StagedDocument,
  found: MongoObject | undefined
): UnknownWrite {
  if (deletedAt !== undefined || origin.kind === 'stub') {
    if (!found) return { kind: 'written' };
    // Of a stub only the key is known: it is still there, so it was not deleted.
    const isAsLoaded = origin.kind !== 'loaded' || sameMongoValue(found, origin.document);
    return isAsLoaded ? { kind: 'notWritten' } : { kind: 'conflict', current: found };
  }
  if (found && sameMongoValue(found, current)) return { kind: 'written' };
  if (origin.kind === 'new') {
    return found ? { kind: 'conflict', current: found } : { kind: 'notWritten' };
  }
  if (!found) return { kind: 'gone' };
  return sameMongoValue(found, origin.document)
    ? { kind: 'notWritten' }
    : { kind: 'conflict', current: found };
}

// ── What will be written ──

export type StagedPlan =
  | MongoUpdatePlan
  | MongoReplacePlan
  | MongoDeletePlan
  | { readonly kind: 'insert'; readonly document: MongoObject };

export function planStaged(target: MongoEditTarget, staged: StagedDocument): StagedPlan {
  const { origin, steps, current, deletedAt } = staged;
  switch (origin.kind) {
    case 'new': {
      const reason = newDocumentProblem(current);
      return reason ? { kind: 'refused', reason } : { kind: 'insert', document: current };
    }
    case 'stub':
      return planDelete(target, origin);
    case 'loaded': {
      if (deletedAt !== undefined) {
        return planDelete(target, { kind: 'document', document: origin.document });
      }
      const edits = fieldEdits(steps);
      return edits
        ? planFieldEdits(target, origin.document, edits)
        : planReplacement(target, origin.document, current);
    }
    default:
      return origin satisfies never;
  }
}

/** The steps as field edits, or undefined when the whole document was written once. */
export function fieldEdits(steps: readonly StagedStep[]): MongoFieldEdit[] | undefined {
  const edits = steps.flatMap(({ step }) => (step.kind === 'replace' ? [] : [step]));
  return edits.length === steps.length ? edits : undefined;
}

const NOT_AN_ID: ReadonlySet<MongoValue['kind']> = new Set(['array', 'regex', 'undefined']);

function newDocumentProblem(document: MongoObject): string | undefined {
  const id = objectEntry(document, '_id');
  if (!id) return 'A new document needs an _id.';
  return NOT_AN_ID.has(id.kind) ? `An _id cannot be of type ${id.kind}.` : undefined;
}

/** Why the change cannot be made to this document, or undefined when it can. For an editor to say while typing. */
export function stepRefusal(
  target: MongoEditTarget,
  state: StagedState,
  subject: StageSubject,
  step: DocumentStep
): string | undefined {
  const changed = withStep(stagedDocument(state, subject.id) ?? unchanged(subject), step, 0);
  if (changed.kind === 'refused') return changed.reason;
  const plan = planStaged(target, changed.staged);
  return plan.kind === 'refused' ? plan.reason : undefined;
}

// ── What the tab says ──

export type StagedKind = 'edited' | 'new' | 'deleted';

export function stagedKind({ origin, deletedAt }: StagedDocument): StagedKind {
  if (deletedAt !== undefined) return 'deleted';
  return origin.kind === 'new' ? 'new' : 'edited';
}

export function countText(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`;
}

/** "3 documents not saved: 2 edited, 1 deleted". */
export function stagedSummary(documents: readonly StagedDocument[]): string {
  const kinds = (['edited', 'new', 'deleted'] as const).flatMap(kind => {
    const count = documents.filter(document => stagedKind(document) === kind).length;
    return count > 0 ? [`${count} ${kind}`] : [];
  });
  return `${countText(documents.length, 'document')} not saved: ${kinds.join(', ')}`;
}

/** One change as the review lists it. */
export interface StagedChange {
  readonly seq: number;
  readonly kind: DocumentStep['kind'] | 'delete' | 'insert';
  readonly path: MongoPath;
  readonly newName?: string;
  readonly before?: MongoValue;
  readonly after?: MongoValue;
  /** How many later changes go with it when it is undone. */
  readonly dependents: number;
}

export function stagedChanges(staged: StagedDocument): StagedChange[] {
  const { origin, steps, deletedAt } = staged;
  let current = originalDocument(origin);
  const changes = steps.map(({ seq, step }, at): StagedChange => {
    const before = current;
    const next = applyStep(before, step);
    if (next.kind === 'object') current = next;
    const dependents = undoneWith(staged, seq).length - 1;
    if (step.kind === 'replace') {
      const kind = origin.kind === 'new' && at === 0 ? 'insert' : 'replace';
      return { seq, kind, path: [], dependents };
    }
    return {
      seq,
      kind: step.kind,
      path: step.path,
      newName: step.kind === 'rename' ? step.name : undefined,
      before: valueAt(before, step.path),
      after: step.kind === 'set' ? step.value : undefined,
      dependents
    };
  });
  if (deletedAt === undefined) return changes;
  return [...changes, { seq: deletedAt, kind: 'delete', path: [], dependents: 0 }];
}
