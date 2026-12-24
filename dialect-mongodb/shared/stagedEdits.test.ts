import { describe, expect, it } from 'vitest';
import type { MongoEditTarget, MongoPath } from './editPlan';
import { readObjectText, readValueText } from './mongoFilterText';
import { shellText } from './mongoShellText';
import { mongoObject, type MongoObject, type MongoValue } from './mongoValue';
import type { ShownDocument } from './documentPage';
import {
  NO_STAGED_EDITS,
  documentId,
  resolveUnknown,
  stagedChanges,
  stagedReducer,
  stagedSummary,
  stepRefusal,
  type DocumentStep,
  type StagedAction,
  type StagedState,
  type StageSubject
} from './stagedEdits';
import { documentRows } from './stagedRows';
import {
  allOrNothingRefusal,
  comparedFields,
  saveItem,
  savedOutcome,
  stagedCommandText,
  uncomparedReason
} from './stagedSave';

const TARGET: MongoEditTarget = { collection: 'orders', collectionKind: 'collection' };

function doc(text: string): MongoObject {
  const read = readObjectText(text);
  if (!read.ok || !read.object) throw new Error(`Not a document: ${text}`);
  return read.object;
}

function value(text: string): MongoValue {
  const read = readValueText(text);
  if (!read.ok) throw new Error(read.error.message);
  return read.value;
}

function subject(text: string, target = TARGET): StageSubject {
  const document = doc(text);
  return { id: documentId(target, document) ?? '', origin: { kind: 'loaded', document } };
}

function stub(text: string): StageSubject {
  const key = doc(text);
  return { id: documentId(TARGET, key) ?? '', origin: { kind: 'stub', key } };
}

const set = (path: MongoPath, text: string): DocumentStep => ({
  kind: 'set',
  path,
  value: value(text)
});
const unset = (...path: MongoPath): DocumentStep => ({ kind: 'unset', path });
const rename = (path: MongoPath, name: string): DocumentStep => ({ kind: 'rename', path, name });
const replace = (text: string): DocumentStep => ({ kind: 'replace', document: doc(text) });

const change = (to: StageSubject, step: DocumentStep, target = TARGET): StagedAction => ({
  type: 'change',
  target,
  subject: to,
  step
});
const remove = (...subjects: StageSubject[]): StagedAction => ({
  type: 'delete',
  target: TARGET,
  subjects
});

function run(actions: readonly StagedAction[], from: StagedState = NO_STAGED_EDITS): StagedState {
  return actions.reduce(stagedReducer, from);
}

const texts = (state: StagedState) => state.documents.map(({ current }) => shellText(current));

const ORDER = subject('{ _id: 1, a: 1, b: { c: 1, d: 2 }, tags: ["x", "y"] }');

describe('making changes', () => {
  it('sets, adds, removes and renames fields by path, at any depth', () => {
    const state = run([
      change(ORDER, set(['a'], '5')),
      change(ORDER, set(['b', 'c'], '"text"')),
      change(ORDER, set(['fresh'], 'true')),
      change(ORDER, unset('b', 'd')),
      change(ORDER, rename(['tags'], 'labels')),
      change(ORDER, set(['labels', 2], '"z"'))
    ]);
    expect(texts(state)).toEqual([
      '{ _id: 1, a: 5, b: { c: "text" }, labels: ["x", "y", "z"], fresh: true }'
    ]);
    expect(state.refusal).toBeUndefined();
  });

  it('counts a second value for the same field as one change', () => {
    const state = run([change(ORDER, set(['a'], '5')), change(ORDER, set(['a'], '6'))]);
    expect(state.documents[0].steps).toHaveLength(1);
    expect(texts(state)[0]).toContain('a: 6');
  });

  it('lets go of a document that is changed back to what was loaded', () => {
    const state = run([change(ORDER, set(['a'], '5')), change(ORDER, set(['a'], '1'))]);
    expect(state.documents).toEqual([]);
  });

  it('takes a change of type alone as a change', () => {
    const state = run([change(ORDER, set(['a'], 'Long("1")'))]);
    expect(state.documents).toHaveLength(1);
  });

  it.each([
    [change(ORDER, set(['_id'], '2')), '_id cannot be changed'],
    [change(ORDER, unset('missing')), 'is not in the document'],
    [change(ORDER, rename(['a'], 'b')), 'already a field "b"'],
    [change(ORDER, set(['x.y'], '1')), 'a dot in its name'],
    [change(ORDER, set(['a'], '2'), { ...TARGET, collectionKind: 'view' }), 'A view is read-only'],
    [change(stub('{ _id: 3 }'), set(['a'], '2')), 'not loaded yet']
  ])('says why it refuses and stages nothing (%#)', (action, reason) => {
    const state = run([action]);
    expect(state.documents).toEqual([]);
    expect(state.refusal).toContain(reason);
    expect(run([{ type: 'clearRefusal' }], state).refusal).toBeUndefined();
  });

  it('adds documents, which need an _id, and edits them before they are saved', () => {
    const refused = run([{ type: 'add', document: doc('{ a: 1 }') }]);
    expect(refused).toMatchObject({ documents: [], refusal: 'A new document needs an _id.' });
    const added = run([{ type: 'add', document: doc('{ _id: 9, a: 1 }') }]);
    const edited = run([change(added.documents[0], set(['a'], '2'))], added);
    expect(texts(edited)).toEqual(['{ _id: 9, a: 2 }']);
    expect(saveItem(TARGET, edited.documents[0], false).kind).toBe('insert');
    expect(run([remove(edited.documents[0])], edited).documents).toEqual([]);
  });

  it('marks a document for deletion, keeps its changes for an undo, and takes no more of them', () => {
    const state = run([
      change(ORDER, set(['a'], '5')),
      remove(ORDER),
      change(ORDER, set(['a'], '6'))
    ]);
    expect(state.refusal).toContain('marked for deletion');
    expect(run([{ type: 'undoLast' }], state).documents[0]).toMatchObject({
      deletedAt: undefined,
      steps: [{ seq: 1 }]
    });
  });

  it('tells documents apart by _id with its type, and by the shard key', () => {
    const sharded = { ...TARGET, shardKey: ['address.city'] };
    const ids = ['{ _id: 1 }', '{ _id: Long("1") }', '{ _id: "1" }'].map(text => subject(text).id);
    expect(new Set(ids).size).toBe(3);
    expect(subject('{ _id: 1, address: { city: "Oslo" } }', sharded).id).not.toBe(
      subject('{ _id: 1, address: { city: "Rome" } }', sharded).id
    );
    expect(documentId(TARGET, mongoObject())).toBeUndefined();
  });

  it('changes nothing while a save runs', () => {
    const saving = run([change(ORDER, set(['a'], '5')), { type: 'saveStarted' }]);
    expect(run([change(ORDER, set(['a'], '6')), { type: 'discardAll' }], saving)).toBe(saving);
    expect(run([{ type: 'saveEnded' }, { type: 'discardAll' }], saving).documents).toEqual([]);
  });

  it('tells an editor beforehand why a change is refused', () => {
    expect(stepRefusal(TARGET, NO_STAGED_EDITS, ORDER, set(['_id'], '7'))).toContain('_id');
    expect(stepRefusal(TARGET, NO_STAGED_EDITS, ORDER, set(['a'], '7'))).toBeUndefined();
  });
});

describe('undoing', () => {
  it('undoes the last change over all documents first', () => {
    const other = subject('{ _id: 2, a: 1 }');
    const state = run([
      change(ORDER, set(['a'], '5')),
      change(other, set(['a'], '5')),
      change(ORDER, set(['b', 'c'], '5'))
    ]);
    const once = run([{ type: 'undoLast' }], state);
    expect(texts(once)[0]).toContain('c: 1');
    const twice = run([{ type: 'undoLast' }], once);
    expect(twice.documents.map(({ id }) => id)).toEqual([ORDER.id]);
    expect(run([{ type: 'undoLast' }, { type: 'undoLast' }], twice).documents).toEqual([]);
  });

  it('takes the later changes that build on the undone one with it, and keeps the others', () => {
    const state = run([
      change(ORDER, set(['a'], '5')),
      change(ORDER, rename(['b'], 'renamed')),
      change(ORDER, set(['renamed', 'c'], '9')),
      change(ORDER, unset('tags', 0))
    ]);
    const [staged] = state.documents;
    expect(stagedChanges(staged).map(({ dependents }) => dependents)).toEqual([0, 1, 0, 0]);
    expect(texts(run([{ type: 'undo', id: staged.id, seq: 2 }], state))).toEqual([
      '{ _id: 1, a: 5, b: { c: 1, d: 2 }, tags: ["y"] }'
    ]);
  });

  it('treats the items of an array as one when their number changes', () => {
    const state = run([
      change(ORDER, unset('tags', 0)),
      change(ORDER, set(['tags', 0], '"changed"'))
    ]);
    // Undone alone, the second change would land on another item.
    expect(run([{ type: 'undo', id: ORDER.id, seq: 1 }], state).documents).toEqual([]);
  });

  it('discards one document or all', () => {
    const state = run([change(ORDER, set(['a'], '5')), remove(subject('{ _id: 2 }'))]);
    expect(run([{ type: 'discard', id: ORDER.id }], state).documents).toHaveLength(1);
    expect(run([{ type: 'discardAll' }], state).documents).toEqual([]);
  });
});

describe('after a save', () => {
  const state = run([change(ORDER, set(['a'], '5'))]);
  const [staged] = state.documents;

  it('drops what was saved and keeps the rest with its outcome', () => {
    const settle = (outcome: Parameters<typeof savedOutcome>[0]) =>
      run([{ type: 'settle', id: ORDER.id, outcome: savedOutcome(outcome) }], state).documents;
    expect(settle({ kind: 'done', documentEjson: '{}' })).toEqual([]);
    expect(settle({ kind: 'unchanged' })).toEqual([]);
    expect(settle({ kind: 'conflict', documentEjson: '{"_id":{"$numberInt":"1"}}' })).toMatchObject(
      [{ steps: staged.steps, outcome: { kind: 'conflict', current: doc('{ _id: 1 }') } }]
    );
    expect(settle({ kind: 'failed', message: 'no' })).toMatchObject([
      { outcome: { message: 'no' } }
    ]);
  });

  it('forgets an outcome when the document is changed again', () => {
    const failed = run(
      [{ type: 'settle', id: ORDER.id, outcome: { kind: 'failed', message: 'no' } }],
      state
    );
    expect(run([change(ORDER, set(['a'], '6'))], failed).documents[0].outcome).toBeUndefined();
  });

  it('tells from the document what became of a write without an answer', () => {
    const { current } = staged;
    const loaded = doc('{ _id: 1, a: 1, b: { c: 1, d: 2 }, tags: ["x", "y"] }');
    const other = doc('{ _id: 1, a: 77 }');
    expect(resolveUnknown(staged, current)).toEqual({ kind: 'written' });
    expect(resolveUnknown(staged, loaded)).toEqual({ kind: 'notWritten' });
    expect(resolveUnknown(staged, other)).toEqual({ kind: 'conflict', current: other });
    expect(resolveUnknown(staged, undefined)).toEqual({ kind: 'gone' });

    const [deleted] = run([remove(ORDER)]).documents;
    expect(resolveUnknown(deleted, undefined)).toEqual({ kind: 'written' });
    expect(resolveUnknown(deleted, loaded)).toEqual({ kind: 'notWritten' });
    expect(resolveUnknown(deleted, other).kind).toBe('conflict');

    const [added] = run([{ type: 'add', document: other }]).documents;
    expect(resolveUnknown(added, undefined)).toEqual({ kind: 'notWritten' });
    expect(resolveUnknown(added, other)).toEqual({ kind: 'written' });
  });
});

describe('what is saved', () => {
  const only = (...actions: StagedAction[]) => run(actions).documents[0];

  it('sends field edits as edits, and the whole document once it was written as text', () => {
    expect(saveItem(TARGET, only(change(ORDER, set(['a'], '5'))), false)).toMatchObject({
      kind: 'edit',
      edit: {
        change: {
          kind: 'fields',
          edits: [{ kind: 'set', path: ['a'], valueEjson: '{"$numberInt":"5"}' }]
        }
      }
    });
    const replaced = only(
      change(ORDER, set(['a'], '5')),
      change(ORDER, replace('{ _id: 1, z: 1 }'))
    );
    expect(saveItem(TARGET, replaced, false)).toMatchObject({
      edit: { change: { kind: 'replace' } }
    });
  });

  it('deletes by comparing, or by key alone once that was agreed to or nothing else is known', () => {
    const deleted = only(remove(ORDER));
    expect(uncomparedReason(TARGET, deleted)).toBeUndefined();
    expect(saveItem(TARGET, deleted, false)).toMatchObject({ target: { kind: 'document' } });
    const uncompared = { kind: 'uncompared', keyEjson: '{"_id":{"$numberInt":"1"}}' };
    expect(saveItem(TARGET, deleted, true)).toEqual({ kind: 'delete', target: uncompared });
    const unloaded = only(remove(stub('{ _id: 1 }')));
    expect(uncomparedReason(TARGET, unloaded)).toContain('was not loaded');
    expect(saveItem(TARGET, unloaded, false)).toEqual({ kind: 'delete', target: uncompared });
  });

  it('shows the statement that will run', () => {
    const edited = stagedCommandText(TARGET, only(change(ORDER, set(['a'], '5'))));
    expect(edited).toMatch(/^db\.orders\.updateOne\(/);
    expect(edited).toContain('$set: { a: 5 }');
    expect(stagedCommandText(TARGET, only(remove(ORDER)))).toMatch(/^db\.orders\.deleteOne\(/);
    expect(stagedCommandText(TARGET, only({ type: 'add', document: doc('{ _id: 1 }') }))).toBe(
      'db.orders.insertOne({ _id: 1 });'
    );
  });

  it('offers one transaction only for one kind of change on a server that has them', () => {
    const { documents } = run([change(ORDER, set(['a'], '5')), remove(subject('{ _id: 2 }'))]);
    expect(allOrNothingRefusal(true, documents.slice(0, 1))).toBeUndefined();
    expect(allOrNothingRefusal(false, documents.slice(0, 1))).toContain('replica set');
    expect(allOrNothingRefusal(true, documents)).toContain('together');
    expect(stagedSummary(documents)).toBe('2 documents not saved: 1 edited, 1 deleted');
  });

  it('compares what was loaded, what the user made of it and what is there now', () => {
    const staged = only(change(ORDER, set(['a'], '5')), change(ORDER, unset('tags')));
    const now = doc('{ _id: 1, a: 7, b: { c: 1, d: 2 }, tags: ["x", "y"], extra: 1 }');
    expect(
      comparedFields(staged, now).map(({ name, isChangedByMe, isChangedThere }) => [
        name,
        isChangedByMe,
        isChangedThere
      ])
    ).toEqual([
      ['a', true, true],
      ['tags', true, false],
      ['extra', false, true]
    ]);
  });
});

describe('documentRows', () => {
  const shown = (text: string): ShownDocument => ({
    kind: 'document',
    value: doc(text),
    byteLength: 10
  });
  const page: ShownDocument[] = [
    shown('{ _id: 1, a: 1, b: { c: 1, d: 2 }, tags: ["x", "y"] }'),
    shown('{ _id: 2 }'),
    { kind: 'stub', key: doc('{ _id: 3 }'), keyEjson: '', byteLength: 10 },
    { kind: 'gone', key: doc('{ _id: 4 }') }
  ];
  const state = run([
    change(ORDER, set(['a'], '5')),
    remove(stub('{ _id: 3 }')),
    { type: 'add', document: doc('{ _id: 9 }') }
  ]);

  it('puts new documents first and the changes on the documents of the page', () => {
    const rows = documentRows(page, state, TARGET, false);
    expect(rows.map(({ id, at, mark, subject: s }) => [id, at, mark, s !== undefined])).toEqual([
      ['new-3', undefined, 'new', true],
      ['0', 0, 'edited', true],
      ['1', 1, undefined, true],
      ['2', 2, 'deleted', true],
      ['3', 3, undefined, false]
    ]);
    expect(rows[1].document).toMatchObject({ value: state.documents[0].current });
  });

  it('leaves documents that are not whole, or cannot be told apart yet, as they came', () => {
    for (const rows of [
      documentRows(page, state, TARGET, true),
      documentRows(page, state, undefined, false)
    ]) {
      expect(rows.slice(1).map(row => row.document)).toEqual(page);
      expect(rows.slice(1).every(row => row.subject === undefined)).toBe(true);
    }
  });
});
