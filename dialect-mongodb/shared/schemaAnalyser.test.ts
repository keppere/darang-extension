import { describe, expect, it } from 'vitest';
import { parseMongoScript } from './mongoScript';
import { mongoObject, type MongoObject } from './mongoValue';
import {
  MAX_SCHEMA_PATHS,
  createSchemaAnalyser,
  type InferredField,
  type InferredNode,
  type InferredSchema
} from './schemaAnalyser';

function doc(text: string): MongoObject {
  const result = parseMongoScript(`db.runCommand(${text})`);
  if (!result.ok) throw new Error(result.error.message);
  const { command } = result.statements[0];
  if (command.kind !== 'runCommand') throw new Error('Expected a document');
  return command.command;
}

function analyse(documents: string[], validator?: string): InferredSchema {
  const analyser = createSchemaAnalyser(validator === undefined ? undefined : doc(validator));
  analyser.add(documents.map(doc));
  return analyser.schema();
}

/** Every path as `path count/outOf type:count …`, items as `path[] type:count …`. */
function lines(node: Pick<InferredNode, 'fields' | 'items'>): string[] {
  const types = (of: InferredNode) =>
    of.types.map(({ type, count }) => ` ${type}:${count}`).join('');
  return [
    ...node.fields.flatMap(field => [
      `${field.path} ${field.count}/${field.outOf}${types(field)}`,
      ...lines(field)
    ]),
    ...(node.items ? [`${node.items.path}${types(node.items)}`, ...lines(node.items)] : [])
  ];
}

describe('documents', () => {
  it('counts types and presence, the most frequent type first', () => {
    const schema = analyse(['{ a: "x", b: 1 }', '{ a: 5 }', '{ a: 6, b: null }', '{ a: 7 }']);
    expect(schema).toMatchObject({ documentCount: 4, isTruncated: false });
    expect(lines(schema)).toEqual(['a 4/4 int:3 string:1', 'b 2/4 int:1 null:1']);
  });

  it('counts a nested field against the objects around it', () => {
    const schema = analyse(['{ a: { b: 1, c: 2 } }', '{ a: { b: 1 } }', '{ a: 3 }', '{}']);
    expect(lines(schema)).toEqual(['a 3/4 object:2 int:1', 'a.b 2/2 int:2', 'a.c 1/2 int:1']);
  });

  it('reads arrays of objects, of arrays and of mixed values', () => {
    const schema = analyse([
      '{ items: [{ sku: "a", qty: 1 }, { sku: "b" }, 5], grid: [[1, 2], [3]], none: [] }'
    ]);
    expect(lines(schema)).toEqual([
      'items 1/1 array:1',
      'items[] object:2 int:1',
      'items[].sku 2/2 string:2',
      'items[].qty 1/2 int:1',
      'grid 1/1 array:1',
      'grid[] array:2',
      'grid[][] int:3',
      'none 1/1 array:1'
    ]);
  });

  it('gives the same result in batches as at once', () => {
    const texts = ['{ a: 1, b: [1] }', '{ a: "x" }', '{ b: [{ c: 1 }] }'];
    const analyser = createSchemaAnalyser();
    for (const text of texts) {
      analyser.add([doc(text)]);
      analyser.schema();
    }
    expect(analyser.schema()).toEqual(analyse(texts));
  });

  it('keeps paths apart whatever the names are', () => {
    const schema = analyse(['{ a: { b: 1 }, "a.b": 1, "a[]": 1, "": 1, "__proto__": { x: 1 } }']);
    expect(lines(schema).map(line => line.split(' ')[0])).toEqual([
      'a',
      'a.b',
      '["a.b"]',
      '["a[]"]',
      '[""]',
      '__proto__',
      '__proto__.x'
    ]);
  });
});

describe('keys that look like data', () => {
  it.each([
    '65f0c1a2b3c4d5e6f7a8b9c0',
    '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    '2026-01-31',
    '2026-01',
    '2026-01-31T10:00:00Z',
    '20260131',
    'someone@example.com'
  ])('collapses %s', key => {
    const schema = analyse([`{ by: { "${key}": { n: 1 }, total: 2 } }`]);
    expect(lines(schema)).toEqual([
      'by 1/1 object:1',
      'by.<key> 1/1 object:1',
      'by.<key>.n 1/1 int:1',
      'by.total 1/1 int:1'
    ]);
    expect(JSON.stringify(schema)).not.toContain(key);
  });

  it('counts an object once however many such keys it has', () => {
    const schema = analyse(['{ days: { "2026-01-01": 1, "2026-01-02": 2 } }', '{ days: {} }']);
    expect(lines(schema)).toEqual(['days 2/2 object:2', 'days.<key> 1/2 int:2']);
    expect(schema.fields[0].fields[0]).toMatchObject({ name: '<key>', isDataKey: true });
  });

  it.each(['2026', '2026-01-31', '65f0c1a2b3c4d5e6f7a8b9c0', 'someone@example.com'])(
    'keeps %s at the top, where it is a column',
    key => {
      const [field] = analyse([`{ "${key}": 1, other: 2 }`]).fields;
      expect(field).toMatchObject({ name: key, isDataKey: false });
    }
  );

  it.each(['address1', 'x2026', 'facade', 'deadbeefdeadbeef', '<key>'])('keeps %s', key => {
    const [by] = analyse([`{ by: { "${key}": 1 } }`]).fields;
    expect(by.fields[0]).toMatchObject({ name: key, isDataKey: false });
  });
});

describe('the path limit', () => {
  const wide = mongoObject(
    Array.from({ length: MAX_SCHEMA_PATHS + 5 }, (_, at) => [`f_${at}`, { kind: 'null' }] as const)
  );

  it('stops at the limit, says so, and still counts the paths it has', () => {
    const analyser = createSchemaAnalyser();
    analyser.add([wide, wide]);
    const schema = analyser.schema();
    expect(schema.isTruncated).toBe(true);
    expect(schema.fields).toHaveLength(MAX_SCHEMA_PATHS);
    expect(schema.fields.every(field => field.count === 2)).toBe(true);
  });

  it('leaves room for the fields of the validator', () => {
    const analyser = createSchemaAnalyser(
      doc('{ $jsonSchema: { properties: { late: { bsonType: "int" } } } }')
    );
    analyser.add([wide]);
    expect(analyser.schema().fields.at(-1)).toMatchObject({ name: 'late', count: 0 });
  });
});

describe('the validator', () => {
  it('adds the fields the documents do not have, after those they have', () => {
    const schema = analyse(
      ['{ b: 1, a: "x" }'],
      `{ $jsonSchema: { bsonType: "object", required: ["a"], properties: {
        rare: { bsonType: ["date", "null"] },
        a: { bsonType: "string" },
        b: { bsonType: "long" },
        flag: { type: "boolean" },
        size: { enum: ["s", "m", 1] },
        items: { bsonType: "array", items: { bsonType: "object", properties: { sku: { bsonType: "objectId" } } } }
      } } }`
    );
    expect(lines(schema)).toEqual([
      'b 1/1 int:1 long:0',
      'a 1/1 string:1',
      'rare 0/1 date:0 null:0',
      'flag 0/1 bool:0',
      'size 0/1 string:0 int:0',
      'items 0/1 array:0',
      'items[] object:0',
      'items[].sku 0/0 objectId:0'
    ]);
  });

  it('reads combined schemas, number, patterns and $and', () => {
    const schema = analyse(
      ['{ days: { "2026-01-01": 1 } }'],
      `{ $and: [{ x: 1 }, { $jsonSchema: { anyOf: [
        { properties: { n: { bsonType: "number" } } },
        { properties: { days: { patternProperties: { "^2": { bsonType: "int" } } } } }
      ] } }] }`
    );
    expect(lines(schema)).toEqual([
      'days 1/1 object:1',
      'days.<key> 1/1 int:1',
      'n 0/1 int:0 long:0 double:0 decimal:0'
    ]);
  });

  it('keeps a key it names, although it looks like data', () => {
    const schema = analyse(['{ "2026": 1 }'], '{ $jsonSchema: { properties: { "2026": {} } } }');
    expect(lines(schema)).toEqual(['["2026"] 1/1 int:1']);
  });

  it.each([
    '{}',
    '{ $jsonSchema: 1 }',
    '{ $jsonSchema: { properties: [], items: 1, bsonType: "odd" } }'
  ])('takes %s without a field', validator => {
    expect(analyse(['{}'], validator).fields).toEqual([]);
  });
});

describe('example values', () => {
  function examplesOf(...documents: string[]) {
    const analyser = createSchemaAnalyser();
    analyser.add(documents.map(doc));
    return { examples: analyser.examples(), schema: analyser.schema() };
  }

  it('gives a few different ones per path, apart from the fields', () => {
    const { examples, schema } = examplesOf(
      '{ a: "secret", tags: ["t1", "t2"], o: { d: ISODate("2026-01-01") } }',
      '{ a: "secret", b: null }',
      '{ a: 2 }',
      '{ a: 3 }',
      '{ a: 4 }'
    );
    expect(examples).toEqual([
      { path: 'a', values: ['"secret"', '2', '3'] },
      { path: 'tags[]', values: ['"t1"', '"t2"'] },
      { path: 'o.d', values: ['ISODate("2026-01-01T00:00:00.000Z")'] }
    ]);
    expect(JSON.stringify(schema)).not.toMatch(/secret|t1|2026/);
  });

  it('cuts long ones, never inside a character', () => {
    const { examples } = examplesOf(`{ a: "${'x'.repeat(38)}😀${'y'.repeat(50)}" }`);
    expect(examples[0].values).toEqual([`"${'x'.repeat(38)}…`]);
  });
});

it('finds a field by its name in the tree', () => {
  const [field]: readonly InferredField[] = analyse(['{ a: 1 }']).fields;
  expect(field).toEqual({
    path: 'a',
    name: 'a',
    isDataKey: false,
    count: 1,
    outOf: 1,
    types: [{ type: 'int', count: 1 }],
    fields: []
  });
});
