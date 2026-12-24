import { describe, expect, it } from 'vitest';
import { explainedQuery } from '@ext/dialect-mongodb/shared/explainOps';
import { readExplainPlan, type ExplainNode } from '@ext/dialect-mongodb/shared/explainPlan';
import { parseMongoScript } from '@ext/dialect-mongodb/shared/mongoScript';
import { mongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import { isReadable, queryText, stageHeading, stageNumbers } from './planText';

const node = (more: Partial<ExplainNode>): ExplainNode => ({
  stage: 'FETCH',
  facts: [],
  indexBounds: [],
  flags: [],
  children: [],
  ...more
});

describe('a stage in words', () => {
  it('has a meaning when it is known, and only its name when it is not', () => {
    expect(stageHeading(node({}))).toEqual({ name: 'FETCH', meaning: 'reads the documents' });
    expect(stageHeading(node({ stage: 'NEW_STAGE' }))).toEqual({ name: 'NEW_STAGE' });
    expect(stageHeading(node({ stage: 'SHARD', label: 's1' }))).toEqual({ name: 'Shard s1' });
  });

  it('says what it examined against what it returned', () => {
    expect(stageNumbers(node({ docsExamined: 10_000, keysExamined: 1, returned: 12 }))).toBe(
      'examined 10,000 documents and 1 key, returned 12'
    );
    expect(stageNumbers(node({ returned: 0 }))).toBe('returned 0');
    expect(stageNumbers(node({}))).toBe('');
  });
});

it('shows the query as shell text, and of a write its filter', () => {
  const textOf = (text: string) => {
    const parsed = parseMongoScript(text);
    const explained = parsed.ok && explainedQuery(parsed.statements[0].command);
    if (!explained || !explained.ok) throw new Error(text);
    return queryText(explained.query);
  };
  const find = 'db.orders.find({ status: "open" }).sort({ at: -1 })';
  expect(textOf(find)).toBe(find);
  expect(textOf('db.orders.deleteMany({ status: "open" })')).toBe(
    'db.orders.find({ status: "open" })'
  );
});

it('does not call a plan clean that it could not read', () => {
  expect(isReadable(readExplainPlan(mongoObject()))).toBe(false);
});
