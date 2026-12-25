import { describe, expect, it } from 'vitest';
import { readObjectText } from './mongoFilterText';
import { createSchemaAnalyser } from './schemaAnalyser';
import { queryPaths, schemaColumns } from './schemaFields';
import { SCHEMA_BUDGETS, shouldSample } from './schemaOps';
import { cutText, percentText, schemaRows, shortCount, sourceText } from './schemaRows';

function analysed(texts: string[], validator?: string) {
  const read = (text: string) => {
    const result = readObjectText(text);
    if (!result.ok || !result.object) throw new Error(`Not a document: ${text}`);
    return result.object;
  };
  const analyser = createSchemaAnalyser(validator ? read(validator) : undefined);
  analyser.add(texts.map(read));
  return { schema: analyser.schema(), examples: analyser.examples() };
}

const ORDERS = analysed(
  [
    '{ status: "open", items: [{ sku: "a" }], _id: 1, by: { "2024-01-01": 1, "2024-01-02": 2 } }',
    '{ status: 5, items: [], _id: 2, "a.b": 1 }',
    '{ status: "new", _id: 3, items: null }'
  ],
  '{ $jsonSchema: { properties: { note: { bsonType: "string" } } } }'
);

describe('schemaRows', () => {
  const rows = (isOpen: boolean) => schemaRows(ORDERS.schema, ORDERS.examples, () => isOpen);

  it('shows the types with their share, how often a field is there, and examples', () => {
    const status = rows(false).find(({ name }) => name === 'status');
    expect(status).toMatchObject({
      kind: 'field',
      depth: 0,
      presence: { ratio: 1, text: '100%', detail: 'In 3 of 3' },
      examples: ['"open"', '5', '"new"']
    });
    expect(status?.types.map(({ share }) => share)).toEqual(['67%', '33%']);
    expect(status?.toggle).toBeUndefined();
  });

  it('puts what is nested under its parent once it is open', () => {
    expect(rows(false).find(({ id }) => id === 'items')).toMatchObject({ toggle: 'closed' });
    const open = rows(true);
    const at = open.findIndex(({ id }) => id === 'items');
    expect(open.slice(at, at + 3)).toMatchObject([
      { name: 'items', toggle: 'open' },
      { name: 'items', kind: 'items', parentId: 'items', depth: 1 },
      { name: 'sku', parentId: 'items[]', depth: 2, presence: { detail: 'In 1 of 1' } }
    ]);
    expect(open.some(({ kind, parentId }) => kind === 'dataKeys' && parentId === 'by')).toBe(true);
  });

  it('says that only the validator names a field', () => {
    expect(rows(false).find(({ name }) => name === 'note')?.presence).toMatchObject({
      ratio: 0,
      text: 'not seen'
    });
  });
});

describe('schemaFields', () => {
  it('gives the top-level fields as columns, _id first', () => {
    const columns = schemaColumns(ORDERS.schema);
    expect(columns[0]).toMatchObject({ name: '_id', isPrimaryKey: true, nullable: false });
    expect(columns.find(({ name }) => name === 'items')).toMatchObject({ nullable: true });
    expect(columns.find(({ name }) => name === 'status')?.type).toContain(' | ');
  });

  it('gives the paths a query can name: none with a dot in the name, none under keys that are data', () => {
    const paths = queryPaths(ORDERS.schema).map(({ path }) => path);
    expect(paths).toEqual(expect.arrayContaining(['status', 'items', 'items.sku', 'by', 'note']));
    expect(paths.filter(path => path.startsWith('by.') || path.startsWith('a.'))).toEqual([]);
  });
});

describe('words for numbers', () => {
  it.each([
    [0, 10, '0%'],
    [10, 10, '100%'],
    [1, 1000, '<1%'],
    [999, 1000, '>99%'],
    [1, 3, '33%']
  ])('%i of %i is %s', (count, outOf, text) => {
    expect(percentText(count, outOf)).toBe(text);
  });

  it.each([
    [8_500, '8,500'],
    [24_000, '24 K'],
    [999_960, '1 M'],
    [2_400_000, '2.4 M'],
    [3_000_000_000, '3 B']
  ])('%i is %s', (count, text) => {
    expect(shortCount(count)).toBe(text);
  });
});

describe('what was read', () => {
  const read = (documentCount: number) => ({ ...ORDERS.schema, documentCount });

  it.each([
    ['sample', 1_000, 2_400_000, 'From 1,000 of 2,400,000 documents, picked at random'],
    ['first', 1_000, 8_500, 'From the first 1,000 of 8,500 documents'],
    ['first', 1_000, undefined, 'From the first 1,000 documents'],
    ['first', 20, 20, 'From all 20 documents'],
    ['first', 1, undefined, 'From the only document']
  ] as const)('%s: %i of %s', (source, count, total, text) => {
    expect(sourceText({ schema: read(count), source, total, budget: 'full' })).toBe(text);
  });

  it('does not say "all" when a limit ended the reading', () => {
    const cut = { schema: read(40), budget: 'full', source: 'first', cutBy: 'size' } as const;
    expect(sourceText(cut)).toBe('From the first 40 documents');
    expect(cutText(cut)).toContain('16 MB');
    expect(cutText({ budget: 'small', cutBy: 'time' })).toContain('5 seconds');
    expect(cutText({ budget: 'small' })).toBeUndefined();
  });

  it('samples only a collection more than 20 times larger than the sample', () => {
    expect(shouldSample(20_000, SCHEMA_BUDGETS.full)).toBe(false);
    expect(shouldSample(20_001, SCHEMA_BUDGETS.full)).toBe(true);
    expect(shouldSample(undefined, SCHEMA_BUDGETS.full)).toBe(false);
  });
});
