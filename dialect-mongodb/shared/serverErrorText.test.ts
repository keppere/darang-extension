import { describe, expect, it } from 'vitest';
import { serverErrorText } from './serverErrorText';

// The texts are those of real servers, 8.0 and 9.0.
const SESSION =
  'lsid: { id: UUID("532e2b8d-13ce-43bf-aa30-1c97c2379b6a") }, $clusterTime: { clusterTime: Timestamp(1798151112, 23), ' +
  'signature: { hash: BinData(0, CF5DA975C71A3CB6D760E0E0A826B3C47BCCEC11), keyId: 7722960048476913666 } }, $db: "shop" }';
const refused = (command: string) =>
  serverErrorText(`not authorized on shop to execute command { ${command}, ${SESSION}`);
const BUILD =
  'Index build failed: de730b7a-7493-4799-9083-5c1d371b684f: Collection shop.p ( 29fbd51e-6b7e-4c29-a725-2c9a53308048 ) :: caused by :: ';

describe('serverErrorText', () => {
  it('says what a user without the right may not do, and which role allows it', () => {
    expect(refused('createIndexes: "p", indexes: [ { key: { q: 1 }, name: "q" } ]')).toBe(
      'Your user may not run createIndexes on the database "shop". It needs a role that allows it, such as readWrite.'
    );
    expect(refused('collMod: "p", validationLevel: "off"')).toContain('such as dbAdmin.');
    expect(refused('find: "p", filter: { name: "Ada" }')).toContain('such as read.');
    expect(refused('aggregate: "p", pipeline: [ { $out: "copy" } ]')).toContain(
      'such as readWrite.'
    );
    expect(refused('aggregate: "p", pipeline: [ { $indexStats: {} } ]')).toBe(
      'Your user may not run aggregate on the database "shop". It needs a role that allows it.'
    );
  });

  it('cuts a command out of any other error', () => {
    const text = serverErrorText(`transaction refused { insert: "p", x: "}", ${SESSION} on shard0`);
    expect(text).toBe('transaction refused { … } on shard0');
    expect(serverErrorText('cut off, lsid: { id: UUID("5')).toBe('cut off, lsid: { … }');
  });

  it('keeps the reason of a huge message, and little of its value', () => {
    const numbers = Array.from({ length: 200_000 }, (_, n) => n).join(', ');
    const text = serverErrorText(
      `BSONObj size: 18389066 (0x118984A) is invalid. Size must be between 0 and 16793600(16MB) First element: : { $gte: [ ${numbers} ] }`
    );
    expect(text).toMatch(/^BSONObj size: 18389066 \(0x118984A\) is invalid\. Size must be/);
    expect(text.length).toBeLessThan(520);
  });

  it('keeps the last cause, which is the reason, after a huge value', () => {
    const text = serverErrorText(
      `PlanExecutor error :: caused by :: ${'x'.repeat(5_000)} :: caused by :: a :: caused by :: Division by zero`
    );
    expect(text).toMatch(/^PlanExecutor error /);
    expect(text).toMatch(/ :: caused by :: Division by zero$/);
    expect(text.length).toBeLessThan(560);
  });

  it('puts the reason of a query that was not planned in front', () => {
    for (const start of ['processing query', 'enumerating plans for query']) {
      expect(
        serverErrorText(
          `error ${start}: ns=shop.pTree: a $eq 1\nSort: {}\nProj: {}\n planner returned error :: caused by :: hint provided does not correspond to an existing index`
        )
      ).toBe(
        'The server could not plan this query: the collection has no index like the one in its hint.'
      );
    }
  });

  it('drops the ids and the progress of an index build', () => {
    const duplicate = 'E11000 duplicate key error collection: shop.p index: a_1 dup key: { a: 1 }';
    expect(serverErrorText(BUILD + duplicate)).toBe(
      'The index was not built: several documents have the same value, { a: 1 }'
    );
    expect(serverErrorText(duplicate)).toBe(duplicate);
    const scan =
      'collection scan stopped. totalRecords: 0; durationMillis: 0ms; phase: collection scan; collectionScanPosition: RecordId(1); readSource: kMajorityCommitted :: caused by :: ';
    for (const reason of [
      'Can\'t extract geo keys: { _id: 1, t: "one" }  geo element must be an array or object: t: "one"',
      "Could not extract geo keys at path 't' for document with _id 1: geo element must be an array or object, got string"
    ]) {
      expect(serverErrorText(`${BUILD}${scan}${reason}`)).toBe(
        'The index was not built: a document has something else than a place in the field. A place is GeoJSON or a pair of coordinates.'
      );
    }
  });

  it.each([
    ['ns does not exist: shop.old.orders', 'There is no collection "old.orders".'],
    ['ns not found shop.orders', 'There is no collection "orders".'],
    [
      'PlanExecutor error during aggregation :: caused by :: Unable to retrieve storageStats in $collStats stage :: caused by :: Collection [shop.orders] not found.',
      'There is no collection "orders".'
    ],
    ['index not found with name [a_1]', 'There is no index "a_1".'],
    ['cannot find index a_1 for ns shop.orders', 'There is no index "a_1".'],
    [
      'Index already exists with a different name: a_1',
      'The same index is there already, with the name "a_1".'
    ],
    [
      'An existing index has the same name as the requested index. When index names are not specified, they are auto generated and can cause conflicts. Please refer to our documentation. Requested index: { v: 2, key: { t: 1 }, name: "a_1" }, existing index: { v: 2, key: { a: 1 }, name: "a_1" }',
      'The name "a_1" is taken by an index with other keys or options.'
    ],
    [
      'An equivalent index already exists with a different name and options. Requested index: { v: 2, key: { _fts: "text", _ftsx: 1 }, name: "s_text", weights: { s: 1 } }, existing index: { v: 2, key: { _fts: "text", _ftsx: 1 }, name: "t_text", weights: { t: 1 } }',
      'A collection can have one text index, and this one has "t_text". One text index can cover several fields.'
    ],
    [
      '"userCommand.indexes[0].fields[0].numDimensions" must be within bounds [1..8192]',
      '"fields[0].numDimensions" must be from 1 to 8192.'
    ],
    [
      '"userCommand.indexes[0].fields[0].numDimensions" must be a integer',
      '"fields[0].numDimensions" must be a whole number.'
    ],
    ['No index with name three exists in namespace shop.orders', 'There is no index "three".'],
    [
      'references non-existent analyzers: nope',
      'The definition names an analyzer that does not exist: nope.'
    ]
  ])('says in plain words: %s', (text, words) => {
    expect(serverErrorText(text)).toBe(words);
  });

  it('hides the login of a URI and leaves an ordinary message alone', () => {
    expect(serverErrorText('no answer from mongodb://ada:s3cret@db/shop')).not.toContain('s3cret');
    expect(serverErrorText('unknown operator: $foo')).toBe('unknown operator: $foo');
  });
});
