import { describe, expect, it } from 'vitest';
import { draftValidator } from './jsonSchemaDraft';
import { readObjectText } from './mongoFilterText';
import { shellText } from './mongoShellText';
import { mongoObject, mongoString, type MongoObject } from './mongoValue';
import { createSchemaAnalyser } from './schemaAnalyser';
import { validatorRefusal } from './validationOps';

function object(text: string): MongoObject {
  const result = readObjectText(text);
  if (!result.ok || !result.object) throw new Error(`No object: ${text}`);
  return result.object;
}

function analysed(documents: readonly MongoObject[], validator?: string) {
  const analyser = createSchemaAnalyser(validator === undefined ? undefined : object(validator));
  analyser.add(documents);
  return analyser;
}

const draftOf = (documents: string[], validator?: string) =>
  shellText(draftValidator(analysed(documents.map(object), validator).schema()));

describe('a draft from the schema', () => {
  it('has the types that were seen, and requires what every document has', () => {
    expect(draftOf(['{ a: 1, b: "x" }', '{ a: 2.5 }', '{ a: 3, b: null }'])).toBe(
      '{ $jsonSchema: { bsonType: "object", required: ["a"], properties: { ' +
        'a: { bsonType: ["int", "double"] }, b: { bsonType: ["string", "null"] } } } }'
    );
  });

  it('goes into objects and arrays, and requires a field of the objects that are there', () => {
    expect(
      draftOf(['{ o: { x: 1, y: 1 }, l: [{ s: "a" }, { s: "b", n: 1 }] }', '{ o: { x: 1 } }'])
    ).toBe(
      '{ $jsonSchema: { bsonType: "object", required: ["o"], properties: { ' +
        'o: { bsonType: "object", required: ["x"], properties: { x: { bsonType: "int" }, y: { bsonType: "int" } } }, ' +
        'l: { bsonType: "array", items: { bsonType: "object", required: ["s"], properties: { ' +
        's: { bsonType: "string" }, n: { bsonType: "int" } } } } } } }'
    );
  });

  it('uses the names the server has for the types', () => {
    expect(draftOf(['{ b: BinData(0, "aGk="), c: Code("x") }'])).toContain(
      'b: { bsonType: "binData" }, c: { bsonType: ["javascript", "javascriptWithScope"] }'
    );
  });

  it('has one rule for keys that look like data, but none next to other fields', () => {
    expect(draftOf(['{ days: { "2026-01-01": 1, "2026-01-02": "x" } }'])).toContain(
      'days: { bsonType: "object", additionalProperties: { bsonType: ["int", "string"] } }'
    );
    expect(draftOf(['{ days: { "2026-01-01": 1, total: 2 } }'])).toContain(
      'days: { bsonType: "object", required: ["total"], properties: { total: { bsonType: "int" } } }'
    );
    expect(draftOf(['{ days: { "2026-01-01": 1, "": 2 } }'])).toContain(
      'days: { bsonType: "object" }'
    );
  });

  it('says nothing of fields that the server cannot name in a schema', () => {
    expect(draftOf(['{ "a.b": 1, "": 1, "$x": 1, a: 1 }'])).toBe(
      '{ $jsonSchema: { bsonType: "object", required: ["a"], properties: { a: { bsonType: "int" } } } }'
    );
  });

  it('can always be saved, whatever a field is called', () => {
    const document = mongoObject([['mapReduce', mongoString('x')]]);
    const draft = draftValidator(analysed([document]).schema());
    expect(validatorRefusal(draft)).toBeUndefined();
    expect(shellText(draft)).toBe(
      '{ $jsonSchema: { bsonType: "object", required: ["mapReduce"] } }'
    );
  });

  it('keeps the types of a field only the present rules name, and drops those not seen', () => {
    const validator =
      '{ $jsonSchema: { properties: { a: { bsonType: "long" }, late: { bsonType: "date" } } } }';
    expect(draftOf(['{ a: 1 }'], validator)).toBe(
      '{ $jsonSchema: { bsonType: "object", required: ["a"], properties: { ' +
        'a: { bsonType: "int" }, late: { bsonType: "date" } } } }'
    );
  });

  it('ends well before the server refuses the depth', () => {
    let document = mongoObject([['a', mongoString('x')]]);
    for (let depth = 0; depth < 150; depth++) document = mongoObject([['a', document]]);
    const text = shellText(draftValidator(analysed([document]).schema()));
    expect(text.split('properties').length).toBeLessThan(50);
  });
});

describe('choices', () => {
  const documents = ['open', 'paid', 'open', 'paid'].map((status, at) =>
    object(
      `{ status: "${status}", name: "n${at}", tags: ["x"], maybe: ${at > 0 ? '"y"' : 'null'} }`
    )
  );

  it('are listed only when asked for, with null where it was seen', () => {
    const analyser = analysed(documents);
    expect(shellText(draftValidator(analyser.schema()))).not.toContain('enum');
    const text = shellText(draftValidator(analyser.schema(), { choices: analyser.choices() }));
    expect(text).toContain('status: { bsonType: "string", enum: ["open", "paid"] }');
    expect(text).toContain('maybe: { bsonType: ["string", "null"], enum: ["y", null] }');
    expect(text).toContain('items: { bsonType: "string", enum: ["x"] }');
    expect(text).toContain('name: { bsonType: "string" }');
  });

  it('are fields with a few texts that come back, and nothing else', () => {
    const many = Array.from({ length: 40 }, (_, at) =>
      object(`{ few: "f${at % 12}", many: "m${at % 13}", mixed: ${at % 2 ? '"a"' : 1},
        long: "${'x'.repeat(101)}", id: "id${at}" }`)
    );
    expect(
      analysed(many)
        .choices()
        .map(({ path }) => path)
    ).toEqual(['few']);
  });
});
