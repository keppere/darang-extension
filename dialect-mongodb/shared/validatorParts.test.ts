import { describe, expect, it } from 'vitest';
import { readObjectText } from './mongoFilterText';
import { shellText } from './mongoShellText';
import type { MongoObject } from './mongoValue';
import { validatorParts } from './validatorParts';

function object(text: string): MongoObject {
  const result = readObjectText(text);
  if (!result.ok || !result.object) throw new Error(`No object: ${text}`);
  return result.object;
}

const parts = (text: string) =>
  validatorParts(object(text)).map(({ path, rule, validator }) => ({
    says: `${path} ${rule}`.trim(),
    validator: shellText(validator)
  }));
const says = (text: string) => parts(text).map(part => part.says);
/** The parts of a schema, without the operator around each. */
const schemas = (text: string) =>
  parts(`{ $jsonSchema: ${text} }`).map(({ validator }) =>
    validator.replace(/^\{ \$jsonSchema: (.*) \}$/, '$1')
  );

describe('a $jsonSchema', () => {
  it('comes apart into one rule for each field and keyword', () => {
    expect(
      parts(`{ $jsonSchema: { bsonType: "object", title: "Order", required: ["a", "b.c"],
        properties: { a: { bsonType: ["int", "null"], description: "how many" } } } }`)
    ).toEqual([
      { says: 'must be object', validator: '{ $jsonSchema: { bsonType: "object" } }' },
      { says: 'a is required', validator: '{ $jsonSchema: { required: ["a"] } }' },
      { says: '["b.c"] is required', validator: '{ $jsonSchema: { required: ["b.c"] } }' },
      {
        says: 'a must be int or null',
        validator: '{ $jsonSchema: { properties: { a: { bsonType: ["int", "null"] } } } }'
      }
    ]);
  });

  it('keeps the way down to a nested rule', () => {
    const nested = '{ properties: { list: { items: { properties: { n: { minimum: 1 } } } } } }';
    expect(schemas(nested)).toEqual([nested]);
    expect(says(`{ $jsonSchema: ${nested} }`)).toEqual(['list[].n must match minimum: 1']);
  });

  it('keeps together what only means something together', () => {
    expect(schemas('{ exclusiveMinimum: true, minimum: 1, maximum: 5 }')).toEqual([
      '{ minimum: 1, exclusiveMinimum: true }',
      '{ maximum: 5 }'
    ]);
    expect(schemas('{ items: [{ bsonType: "int" }], additionalItems: false }')).toEqual([
      '{ items: [{ bsonType: "int" }] }',
      '{ additionalItems: false, items: [{ bsonType: "int" }] }'
    ]);
    expect(
      schemas(`{ properties: { a: { bsonType: "int" } }, patternProperties: { "^x": {} },
        additionalProperties: false }`)
    ).toEqual([
      '{ properties: { a: { bsonType: "int" } } }',
      '{ patternProperties: { "^x": {} } }',
      '{ properties: { a: {} }, patternProperties: { "^x": {} }, additionalProperties: false }'
    ]);
  });

  it('leaves out what the server ignores', () => {
    expect(schemas('{ additionalItems: false, items: { bsonType: "int" } }')).toEqual([
      '{ items: { bsonType: "int" } }'
    ]);
    expect(schemas('{ additionalItems: false }')).toEqual([]);
  });

  it.each(['{ allOf: [{ required: ["a"] }] }', '{ properties: 5 }', '{ required: "a" }'])(
    'keeps %s whole',
    text => {
      expect(schemas(text)).toEqual([text]);
    }
  );
});

describe('query operators', () => {
  it('come apart where all of them have to match', () => {
    expect(
      says(`{ status: { $in: ["a", "b"] }, $comment: "x", $and: [{ n: 1 }, { $or: [{ a: 1 }] }],
        $jsonSchema: { required: ["a"] } }`)
    ).toEqual([
      'status must match { $in: ["a", "b"] }',
      'n must match 1',
      'must match $or: [{ a: 1 }]',
      'a is required'
    ]);
  });

  it('are cut when they are long', () => {
    const [text] = says(`{ a: "${'x'.repeat(500)}" }`);
    expect(text.length).toBeLessThan(230);
  });
});
