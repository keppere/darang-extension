import { describe, expect, it } from 'vitest';
import { completeRulesText } from './rulesCompletion';

const PATHS = [
  { path: '_id', types: 'ObjectId' },
  { path: 'status', types: 'string' },
  { path: 'address', types: 'object' },
  { path: 'address.city', types: 'string' },
  { path: 'items', types: 'array' },
  { path: 'items.sku', types: 'string' },
  { path: 'a|b', types: 'string' }
];

/** `|` is the cursor. */
function complete(marked: string) {
  const cursor = marked.indexOf('|');
  const text = marked.replace('|', '');
  const completion = completeRulesText(text, cursor, PATHS);
  const labels = completion?.items.map(({ label }) => label) ?? [];
  const accept = (label: string) => {
    const item = completion?.items.find(other => other.label === label);
    if (!completion || !item) throw new Error(`${label} is not offered`);
    const { insert, cursorAt } = item;
    const shown = `${insert.slice(0, cursorAt)}|${insert.slice(cursorAt)}`;
    return text.slice(0, completion.from) + shown + text.slice(completion.to);
  };
  return { labels, accept };
}

describe('keywords of a schema', () => {
  it.each([
    '{ $jsonSchema: { |',
    '{ $jsonSchema: { required: ["a"], |',
    '{ "$jsonSchema": { properties: { a: { |',
    '{ $jsonSchema: { properties: { a: { items: { |',
    '{ $jsonSchema: { anyOf: [{ |',
    '{ $jsonSchema: { items: [{ |',
    '{ $jsonSchema: { not: { |'
  ])('are offered at %s', text => {
    expect(complete(text).labels).toEqual(expect.arrayContaining(['bsonType', 'enum', 'items']));
  });

  it.each([
    '|',
    '{ $jsonSchema: |',
    '{ $jsonSchema: { enum: [|',
    '{ $jsonSchema: { enum: [{ |',
    '{ $jsonSchema: { title: |',
    '{ $jsonSchema: { anyOf: [|'
  ])('are not offered at %s', text => {
    expect(complete(text).labels).toEqual([]);
  });

  it('bring the start of their value, and no second colon', () => {
    expect(complete('{ $jsonSchema: { bs|').accept('bsonType')).toBe(
      '{ $jsonSchema: { bsonType: "|"'
    );
    expect(complete('{ $jsonSchema: { req| } }').accept('required')).toBe(
      '{ $jsonSchema: { required: ["|"] } }'
    );
    expect(complete('{ $jsonSchema: { min|: 5 } }').accept('minimum')).toBe(
      '{ $jsonSchema: { minimum|: 5 } }'
    );
  });
});

describe('types', () => {
  it('are offered as the value of bsonType and in a list of them', () => {
    expect(complete('{ $jsonSchema: { bsonType: |').labels).toContain('objectId');
    expect(complete('{ $jsonSchema: { bsonType: "da|"').accept('date')).toBe(
      '{ $jsonSchema: { bsonType: "date"|'
    );
    expect(complete('{ $jsonSchema: { bsonType: ["int", l|').accept('long')).toBe(
      '{ $jsonSchema: { bsonType: ["int", "long"|'
    );
  });

  it('come first when they are typed in full', () => {
    expect(complete('{ $jsonSchema: { bsonType: "obj|"').labels).toEqual(['objectId', 'object']);
    expect(complete('{ $jsonSchema: { bsonType: "object|"').labels).toEqual(['object', 'objectId']);
  });

  it('are the ones of JSON for type', () => {
    const { labels } = complete('{ $jsonSchema: { type: "|"');
    expect(labels).toContain('boolean');
    expect(labels).not.toContain('objectId');
  });
});

describe('fields', () => {
  it('are offered as properties, those right below the path', () => {
    expect(complete('{ $jsonSchema: { properties: { |').labels).toEqual([
      '_id',
      'status',
      'address',
      'items',
      'a|b'
    ]);
    const inside = '{ $jsonSchema: { properties: { address: { properties: { |';
    expect(complete(inside).labels).toEqual(['city']);
    const inItems = '{ $jsonSchema: { properties: { items: { items: { required: ["|"';
    expect(complete(inItems).labels).toEqual(['sku']);
  });

  it('bring the start of their rules', () => {
    expect(complete('{ $jsonSchema: { properties: { st|').accept('status')).toBe(
      '{ $jsonSchema: { properties: { status: { bsonType: "|" }'
    );
    expect(complete('{ $jsonSchema: { properties: { st|: {} } } }').accept('status')).toBe(
      '{ $jsonSchema: { properties: { status|: {} } } }'
    );
  });
});

describe('outside a schema', () => {
  it('offers $jsonSchema next to what a filter takes', () => {
    expect(complete('{ |').labels.slice(0, 2)).toEqual(['$jsonSchema', '_id']);
    expect(complete('{ $j|').accept('$jsonSchema')).toBe('{ $jsonSchema: { | }');
    expect(complete('{ status: { $i|').labels).toEqual(['$in']);
    expect(complete('{ status: { |').labels).not.toContain('$jsonSchema');
  });
});
