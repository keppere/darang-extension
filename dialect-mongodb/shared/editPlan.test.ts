import { describe, expect, it } from 'vitest';
import {
  MAX_EDITABLE_BYTES,
  MAX_EDITED_BYTES,
  collectionEditRefusal,
  documentKey,
  planDelete,
  planDocumentLookup,
  planFieldEdits,
  planReplacement,
  type MongoEditTarget,
  type MongoFieldEdit
} from './editPlan';
import { parseMongoScript } from './mongoScript';
import { shellText } from './mongoShellText';
import {
  mongoObject,
  mongoString,
  objectEntry,
  type MongoObject,
  type MongoValue
} from './mongoValue';

const TARGET: MongoEditTarget = { collection: 'orders', collectionKind: 'collection' };
const ENCRYPTED = 'BinData(6, "aGk=")';

function doc(text: string): MongoObject {
  const result = parseMongoScript(`db.c.insertOne(${text})`);
  if (!result.ok) throw new Error(result.error.message);
  const [{ command }] = result.statements;
  if (command.kind !== 'insertOne') throw new Error('Not a document');
  return command.document;
}

function value(text: string): MongoValue {
  return objectEntry(doc(`{ v: ${text} }`), 'v') ?? { kind: 'null' };
}

const set = (path: MongoFieldEdit['path'], text: string): MongoFieldEdit => ({
  kind: 'set',
  path,
  value: value(text)
});
const unset = (...path: (string | number)[]): MongoFieldEdit => ({ kind: 'unset', path });
const rename = (path: MongoFieldEdit['path'], name: string): MongoFieldEdit => ({
  kind: 'rename',
  path,
  name
});

/** The plan as shell text: the update and the conditions of the filter's `$expr`. */
function plan(
  loaded: string,
  edits: MongoFieldEdit[],
  target = TARGET
): { update: string; checks: string[]; filter: MongoObject } {
  const result = planFieldEdits(target, doc(loaded), edits);
  if (result.kind !== 'update') throw new Error(JSON.stringify(result));
  const condition = objectEntry(result.filter, '$expr');
  const and = condition?.kind === 'object' ? objectEntry(condition, '$and') : undefined;
  const checks = and?.kind === 'array' ? and.items : condition ? [condition] : [];
  return { update: shellText(result.update), checks: checks.map(shellText), filter: result.filter };
}

function refusal(loaded: string, edits: MongoFieldEdit[], target = TARGET): string {
  const result = planFieldEdits(target, doc(loaded), edits);
  return result.kind === 'refused' ? result.reason : `not refused: ${result.kind}`;
}

const typeIs = (path: string, type: string): string =>
  `{ $eq: [{ $type: "$${path}" }, "${type}"] }`;
const valueIs = (path: string, text: string): string =>
  `{ $eq: ["$${path}", { $literal: ${text} }] }`;

describe('field edits', () => {
  it('compares the loaded value and its type', () => {
    const { update, checks, filter } = plan('{ _id: 1, a: 1 }', [set(['a'], '2')]);
    expect(update).toBe('{ $set: { a: 2 } }');
    expect(checks).toEqual([typeIs('a', 'int'), valueIs('a', '1')]);
    expect(filter.entries.map(([key]) => key)).toEqual(['_id', '$expr']);
    expect(objectEntry(filter, '_id')).toEqual(value('{ $eq: 1 }'));
  });

  it('runs under the simple collation and carries the key alone for the second read', () => {
    const result = planFieldEdits(TARGET, doc('{ _id: "a", b: 1 }'), [set(['b'], '2')]);
    expect(result).toMatchObject({
      collation: doc('{ locale: "simple" }'),
      keyFilter: doc('{ _id: { $eq: "a" } }')
    });
  });

  it('tells null from a missing field', () => {
    expect(plan('{ _id: 1, a: null }', [set(['a'], '1')]).checks).toEqual([
      typeIs('a', 'null'),
      valueIs('a', 'null')
    ]);
    expect(plan('{ _id: 1 }', [set(['a'], '1')]).checks).toEqual([typeIs('a', 'missing')]);
  });

  it('tells an array from an element it contains', () => {
    expect(plan('{ _id: 1, a: 5 }', [set(['a'], '6')]).checks).toContain(typeIs('a', 'int'));
    expect(plan('{ _id: 1, a: [5] }', [unset('a')]).checks).toContain(typeIs('a', 'array'));
  });

  it('requires every parent to still be an object', () => {
    const { update, checks } = plan('{ _id: 1, a: { b: { c: 1 } } }', [set(['a', 'b', 'c'], '2')]);
    expect(update).toBe('{ $set: { "a.b.c": 2 } }');
    expect(checks).toEqual([
      typeIs('a', 'object'),
      typeIs('a.b', 'object'),
      typeIs('a.b.c', 'int'),
      valueIs('a.b.c', '1')
    ]);
  });

  it('does not read a loaded text as a field path', () => {
    expect(plan('{ _id: 1, a: "$b" }', [unset('a')]).checks).toContain(valueIs('a', '"$b"'));
  });

  it.each([
    ['1.5', 'double'],
    ['"x"', 'string'],
    ['{ b: 1 }', 'object'],
    ['BinData(0, "")', 'binData'],
    ['undefined', 'undefined'],
    ['ObjectId("0123456789abcdef01234567")', 'objectId'],
    ['true', 'bool'],
    ['new Date(0)', 'date'],
    ['/a/', 'regex'],
    ['Code("x")', 'javascript'],
    ['Code("x", {})', 'javascriptWithScope'],
    ['BSONSymbol("x")', 'symbol'],
    ['Timestamp(1, 1)', 'timestamp'],
    ['NumberLong(1)', 'long'],
    ['NumberDecimal(1)', 'decimal'],
    ['MinKey()', 'minKey'],
    ['MaxKey()', 'maxKey']
  ])('names the type of %s as the server does', (text, type) => {
    expect(plan(`{ _id: 1, a: ${text} }`, [unset('a')]).checks[0]).toBe(typeIs('a', type));
  });

  it('saves a change of only the type of a number', () => {
    expect(plan('{ _id: 1, a: 1 }', [set(['a'], '1.0')]).update).toBe('{ $set: { a: 1.0 } }');
  });

  it('replaces the whole outermost array for a change inside it', () => {
    const loaded = '{ _id: 1, a: { items: [{ q: [1, 2] }, { q: 3 }] } }';
    const { update, checks } = plan(loaded, [
      set(['a', 'items', 0, 'q', 1], '9'),
      unset('a', 'items', 1)
    ]);
    expect(update).toBe('{ $set: { "a.items": [{ q: [1, 9] }] } }');
    expect(checks).toEqual([
      typeIs('a', 'object'),
      typeIs('a.items', 'array'),
      valueIs('a.items', '[{ q: [1, 2] }, { q: 3 }]')
    ]);
  });

  it('adds to the end of an array', () => {
    expect(plan('{ _id: 1, a: [1] }', [set(['a', 1], '2')]).update).toBe('{ $set: { a: [1, 2] } }');
  });
});

describe('several edits', () => {
  it('become one update with all their checks', () => {
    const { update, checks } = plan('{ _id: 1, a: 1, b: 2, c: 3 }', [
      set(['a'], '10'),
      unset('b'),
      rename(['c'], 'd')
    ]);
    expect(update).toBe('{ $set: { a: 10 }, $unset: { b: "" }, $rename: { c: "d" } }');
    expect(checks).toHaveLength(7);
  });

  it('merges edits of the same field and of fields inside each other', () => {
    expect(plan('{ _id: 1, a: 1 }', [set(['a'], '2'), set(['a'], '3')]).update).toBe(
      '{ $set: { a: 3 } }'
    );
    const inner = [set(['a', 'b'], '2'), set(['a'], '{ x: 1 }'), set(['a', 'y'], '2')];
    const { update, checks } = plan('{ _id: 1, a: { b: 1 } }', inner);
    expect(update).toBe('{ $set: { a: { x: 1, y: 2 } } }');
    expect(checks).toEqual([typeIs('a', 'object'), valueIs('a', '{ b: 1 }')]);
    expect(plan('{ _id: 1, a: { b: 1 } }', [set(['a', 'b'], '2'), unset('a')]).update).toBe(
      '{ $unset: { a: "" } }'
    );
  });

  it('keeps fields apart whose names only start the same', () => {
    const { update } = plan('{ _id: 1, a: { b: 1 }, ab: 1 }', [
      set(['a', 'b'], '2'),
      set(['ab'], '2')
    ]);
    expect(update).toBe('{ $set: { "a.b": 2, ab: 2 } }');
  });

  it('are nothing when they undo each other', () => {
    const loaded = doc('{ _id: 1, a: 1, b: 1 }');
    const nothing = [
      [],
      [set(['a'], '1')],
      [set(['a'], '2'), set(['a'], '1')],
      [set(['c'], '2'), unset('c')],
      [rename(['a'], 'c'), rename(['c'], 'a')],
      [rename(['a'], 'a')]
    ];
    for (const edits of nothing) {
      expect(planFieldEdits(TARGET, loaded, edits)).toEqual({ kind: 'unchanged' });
    }
  });
});

describe('renames', () => {
  it('require the new name to still be missing', () => {
    const { update, checks } = plan('{ _id: 1, a: { b: 1 } }', [rename(['a', 'b'], 'c')]);
    expect(update).toBe('{ $rename: { "a.b": "a.c" } }');
    expect(checks).toEqual([
      typeIs('a', 'object'),
      typeIs('a.b', 'int'),
      valueIs('a.b', '1'),
      typeIs('a', 'object'),
      typeIs('a.c', 'missing')
    ]);
  });

  it('twice are one rename', () => {
    const { update, checks } = plan('{ _id: 1, a: 1 }', [rename(['a'], 'b'), rename(['b'], 'c')]);
    expect(update).toBe('{ $rename: { a: "c" } }');
    expect(checks).toContain(typeIs('c', 'missing'));
  });

  it('with a changed value are a set and an unset', () => {
    for (const edits of [
      [rename(['a'], 'b'), set(['b', 'x'], '2')],
      [set(['a', 'x'], '2'), rename(['a'], 'b')]
    ]) {
      const { update, checks } = plan('{ _id: 1, a: { x: 1 } }', edits);
      expect(update).toBe('{ $set: { b: { x: 2 } }, $unset: { a: "" } }');
      expect(checks).toContain(typeIs('b', 'missing'));
    }
  });

  it('onto a removed field check what was there', () => {
    const { update, checks } = plan('{ _id: 1, a: 1, b: 2 }', [unset('b'), rename(['a'], 'b')]);
    expect(update).toBe('{ $set: { b: 1 }, $unset: { a: "" } }');
    expect(checks).toContain(valueIs('b', '2'));
  });

  it('can swap two fields', () => {
    const swap = [rename(['a'], 't'), rename(['b'], 'a'), rename(['t'], 'b')];
    expect(plan('{ _id: 1, a: 1, b: 2 }', swap).update).toBe('{ $set: { a: 2, b: 1 } }');
  });

  it('inside an array replace the array', () => {
    expect(plan('{ _id: 1, a: [{ b: 1 }] }', [rename(['a', 0, 'b'], 'c')]).update).toBe(
      '{ $set: { a: [{ c: 1 }] } }'
    );
  });

  it('refuse a name that is taken', () => {
    expect(refusal('{ _id: 1, a: 1, b: 2 }', [rename(['a'], 'b')])).toMatch(/already a field "b"/);
  });
});

describe('sharded collections', () => {
  const sharded: MongoEditTarget = { ...TARGET, shardKey: ['region', 'address.city', '_id'] };
  const loaded = '{ _id: 1, region: "eu", address: { city: "Oslo", zip: 1 }, a: 1 }';

  it('put the loaded shard key into every filter', () => {
    const key = '{ _id: { $eq: 1 }, region: { $eq: "eu" }, "address.city": { $eq: "Oslo" } }';
    const result = planFieldEdits(sharded, doc(loaded), [set(['a'], '2')]);
    expect(result).toMatchObject({ keyFilter: doc(key) });
    expect(
      planReplacement(sharded, doc(loaded), doc(loaded.replace('a: 1', 'a: 2')))
    ).toMatchObject({
      keyFilter: doc(key)
    });
    expect(
      planDelete(sharded, {
        kind: 'stub',
        key: doc('{ _id: 1, region: "eu", address: { city: "Oslo" } }')
      })
    ).toMatchObject({ filter: doc(key) });
  });

  it('look for a missing shard key field as null, as the server files it', () => {
    const { filter } = plan('{ _id: 1, a: 1 }', [set(['a'], '2')], {
      ...TARGET,
      shardKey: ['region']
    });
    expect(objectEntry(filter, 'region')).toEqual(value('{ $eq: null }'));
  });

  it('refuse changes to the shard key, directly or through a parent', () => {
    for (const edit of [
      set(['region'], '"us"'),
      unset('address', 'city'),
      rename(['address'], 'home'),
      set(['address'], '{ city: "Rome", zip: 1 }')
    ]) {
      expect(refusal(loaded, [edit], sharded)).toMatch(/shard key/);
    }
    const moved = doc(loaded.replace('eu', 'us'));
    expect(planReplacement(sharded, doc(loaded), moved)).toMatchObject({ kind: 'refused' });
  });

  it('allow other fields next to it', () => {
    expect(plan(loaded, [set(['address', 'zip'], '2')], sharded).update).toBe(
      '{ $set: { "address.zip": 2 } }'
    );
  });
});

describe('what cannot be edited', () => {
  it.each([
    [{ ...TARGET, collectionKind: 'view' }, /view/],
    [{ ...TARGET, collectionKind: 'timeseries' }, /time series/],
    [{ ...TARGET, collection: 'system.js' }, /System/],
    [{ ...TARGET, capped: true }, /capped/]
  ] as [MongoEditTarget, RegExp][])('%o', (target, reason) => {
    const document = doc('{ _id: 1, a: 1 }');
    expect(collectionEditRefusal(target)).toMatch(reason);
    expect(refusal('{ _id: 1, a: 1 }', [set(['a'], '2')], target)).toMatch(reason);
    expect(planReplacement(target, document, doc('{ _id: 1 }'))).toMatchObject({ kind: 'refused' });
    expect(planDelete(target, { kind: 'document', document })).toMatchObject({ kind: 'refused' });
  });

  it('_id', () => {
    for (const edit of [set(['_id'], '2'), unset('_id'), rename(['_id'], 'id')]) {
      expect(refusal('{ _id: 1 }', [edit])).toMatch(/Duplicate the document/);
    }
    expect(refusal('{ _id: { a: 1 } }', [set(['_id', 'a'], '2')])).toMatch(/Duplicate/);
    expect(refusal('{ a: 1 }', [set(['a'], '2')])).toMatch(/no _id/);
  });

  it.each([
    ['{ _id: 1, a: 1, "b.c": 1 }', /a dot in its name/],
    ['{ _id: 1, a: 1, "": 1 }', /an empty name/]
  ])('single fields of %s', (loaded, reason) => {
    expect(refusal(loaded, [set(['a'], '2')])).toMatch(reason);
  });

  it('a field inside a reference, but any other field next to it', () => {
    const loaded = '{ _id: 1, a: 1, b: { $ref: "c", $id: 1 }, l: [{ $ref: "c", $id: 1 }] }';
    expect(refusal(loaded, [set(['b', '$id'], '2')])).toMatch(/starts with "\$"/);
    expect(refusal(loaded, [unset('b', '$id')])).toMatch(/starts with "\$"/);
    expect(plan(loaded, [set(['a'], '2')])).toMatchObject({
      update: '{ $set: { a: 2 } }',
      checks: [typeIs('a', 'int'), valueIs('a', '1')]
    });
    expect(plan(loaded, [unset('b')]).update).toBe('{ $unset: { b: "" } }');
  });

  it('single fields of a document with a repeated name', () => {
    const twice = mongoObject([...doc('{ _id: 1, a: 1 }').entries, ['a', mongoString('x')]]);
    expect(planFieldEdits(TARGET, twice, [unset('a')])).toMatchObject({
      reason: expect.stringMatching(/same name/)
    });
  });

  it('new names a path cannot reach', () => {
    for (const name of ['a.b', '$a', '']) {
      expect(refusal('{ _id: 1 }', [set([name], '1')])).toMatch(/Edit Document as Text…/);
      expect(refusal('{ _id: 1, a: 1 }', [rename(['a'], name)])).toMatch(/Edit Document as Text…/);
    }
  });

  it('paths that lead nowhere', () => {
    expect(refusal('{ _id: 1 }', [unset('a')])).toMatch(/"a" is not in the document/);
    expect(refusal('{ _id: 1 }', [set(['a', 'b'], '1')])).toMatch(/"a" is not in the document/);
    expect(refusal('{ _id: 1, a: 1 }', [set(['a', 'b'], '1')])).toMatch(/no place/);
    expect(refusal('{ _id: 1, a: [1] }', [set(['a', 5], '1')])).toMatch(/no place/);
    expect(refusal('{ _id: 1, a: [1] }', [rename(['a', 0], 'b')])).toMatch(/cannot|can be renamed/);
    expect(refusal('{ _id: 1 }', [set([], '1')])).toMatch(/Choose a field/);
  });

  it('encrypted fields, in any kind of edit', () => {
    const loaded = `{ _id: 1, a: ${ENCRYPTED}, b: { c: ${ENCRYPTED} }, d: 1 }`;
    for (const edit of [set(['a'], '1'), unset('b'), rename(['a'], 'x'), set(['b', 'c'], 'null')]) {
      expect(refusal(loaded, [edit])).toMatch(/Encrypted/);
    }
    expect(plan(loaded, [set(['d'], '2')]).update).toBe('{ $set: { d: 2 } }');
    const without = planReplacement(TARGET, doc(loaded), doc('{ _id: 1 }'));
    expect(without).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/Encrypted/) });
    expect(refusal('{ _id: 1, __safeContent__: [1] }', [unset('__safeContent__')])).toMatch(
      /Encrypted/
    );
  });
});

describe('sizes', () => {
  const sized = (bytes: number): MongoObject =>
    mongoObject([...doc('{ _id: 1 }').entries, ['a', mongoString('x'.repeat(bytes))]]);

  it('refuses to edit over 4 MB, or to more than 8 MB', () => {
    const large = sized(MAX_EDITABLE_BYTES);
    expect(planFieldEdits(TARGET, large, [unset('a')])).toMatchObject({
      reason: expect.stringMatching(/4 MB/)
    });
    expect(planReplacement(TARGET, large, sized(1))).toMatchObject({ kind: 'refused' });
    expect(planReplacement(TARGET, sized(1), sized(MAX_EDITED_BYTES))).toMatchObject({
      reason: expect.stringMatching(/8 MB/)
    });
    expect(planReplacement(TARGET, sized(1), large)).toMatchObject({ kind: 'replace' });
  });

  it('does not look for a document by a key without the shard key', () => {
    const sharded = { ...TARGET, shardKey: ['region', 'address.city'] };
    const old = doc('{ _id: 1, region: "eu" }');
    for (const plan of [
      planDelete(sharded, { kind: 'stub', key: old }),
      planDocumentLookup(sharded, old)
    ]) {
      expect(plan).toMatchObject({
        kind: 'refused',
        reason: expect.stringContaining('"address"')
      });
    }
    const key = documentKey(sharded, old);
    expect(key).toEqual(doc('{ _id: 1, region: "eu", address: null }'));
    expect(planDelete(sharded, { kind: 'stub', key })).toMatchObject({ kind: 'delete' });
    expect(planDocumentLookup(sharded, key)).toMatchObject({ kind: 'lookup' });
  });

  it('deletes a larger document, or a stub, by its key alone and says so', () => {
    const byKey = { kind: 'delete', compared: false, filter: doc('{ _id: { $eq: 1 } }') };
    const large = sized(MAX_EDITABLE_BYTES);
    expect(planDelete(TARGET, { kind: 'document', document: large })).toMatchObject(byKey);
    expect(planDelete(TARGET, { kind: 'stub', key: doc('{ _id: 1 }') })).toMatchObject(byKey);
  });
});

describe('whole documents', () => {
  const loaded = doc('{ _id: 1, "a.b": "$x" }');
  const filter = doc(
    '{ _id: { $eq: 1 }, $expr: { $eq: ["$$ROOT", { $literal: { _id: 1, "a.b": "$x" } }] } }'
  );

  it('are replaced only when nothing in them changed', () => {
    const replacement = doc('{ _id: 1, "a.b": 2, c: { $ref: "x" } }');
    expect(planReplacement(TARGET, loaded, replacement)).toMatchObject({
      kind: 'replace',
      filter,
      replacement,
      collation: doc('{ locale: "simple" }')
    });
  });

  it('are deleted by the same check', () => {
    expect(planDelete(TARGET, { kind: 'document', document: loaded })).toMatchObject({
      kind: 'delete',
      compared: true,
      filter
    });
  });

  it('notice a new field order or number type as a change', () => {
    const plain = doc('{ _id: 1, a: 1, b: 1 }');
    expect(planReplacement(TARGET, plain, plain)).toEqual({ kind: 'unchanged' });
    for (const text of ['{ _id: 1, b: 1, a: 1 }', '{ _id: 1, a: 1.0, b: 1 }']) {
      expect(planReplacement(TARGET, plain, doc(text))).toMatchObject({ kind: 'replace' });
    }
  });

  it('keep their _id and take no operators', () => {
    expect(planReplacement(TARGET, loaded, doc('{ _id: 2 }'))).toMatchObject({
      reason: expect.stringMatching(/Duplicate/)
    });
    expect(planReplacement(TARGET, loaded, doc('{ a: 1 }'))).toMatchObject({ kind: 'refused' });
    expect(planReplacement(TARGET, loaded, doc('{ _id: 1, $set: {} }'))).toMatchObject({
      reason: expect.stringMatching(/top-level/)
    });
  });
});
