import { describe, expect, it } from 'vitest';
import { completeQueryText, type CompletedText } from './filterCompletion';
import { readObjectText } from './mongoFilterText';

const PATHS = [
  { path: '_id', types: 'ObjectId' },
  { path: 'status', types: 'string' },
  { path: 'address', types: 'object' },
  { path: 'address.city', types: 'string' },
  { path: 'items', types: 'array' },
  { path: 'items.sku', types: 'string' },
  { path: 'first name', types: 'string' }
];

/** `|` is the cursor. */
function complete(marked: string, completed: CompletedText = 'filter') {
  const cursor = marked.indexOf('|');
  const text = marked.replace('|', '');
  const completion = completeQueryText(text, cursor, PATHS, completed);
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

const FIELD_NAMES = PATHS.map(({ path }) => path);

describe('names of fields', () => {
  it.each(['{ |', '{|}', '{ status: "open", |', '{ $or: [{ |', '{ a: /x,{/, |', "{ 'a,{': 1, |"])(
    'are offered at %s',
    text => {
      expect(complete(text).labels).toEqual(expect.arrayContaining(FIELD_NAMES));
    }
  );

  it.each([
    '|',
    '{ status: "o|',
    '{ status: "open" |',
    '{ status: 5|',
    '{ // |',
    '{ at: ISODate(|',
    '{ status: { $in: [|',
    '{ $expr: { |'
  ])('are not offered at %s', text => {
    expect(complete(text).labels.filter(label => !label.startsWith('$'))).toEqual([]);
  });

  it('are narrowed by what is typed, those that start with it first', () => {
    expect(complete('{ it|').labels).toEqual(['items', 'items.sku', 'address.city']);
    expect(complete('{ STA|').labels).toEqual(['status']);
  });

  it('are quoted when they are paths or no plain word', () => {
    expect(complete('{ sta|').accept('status')).toBe('{ status: |');
    expect(complete('{ address.c|').accept('address.city')).toBe('{ "address.city": |');
    expect(complete('{ fi|').accept('first name')).toBe('{ "first name": |');
  });

  it('take the place of an open string, with the quote behind it', () => {
    expect(complete('{ "addr|"').accept('address.city')).toBe('{ "address.city": |');
    expect(complete("{ 'addr|").accept('address.city')).toBe("{ 'address.city': |");
  });

  it('bring no second colon', () => {
    expect(complete('{ sta|: 5 }').accept('status')).toBe('{ status|: 5 }');
  });

  it('are those of the items inside $elemMatch', () => {
    expect(complete('{ items: { $elemMatch: { s|').accept('sku')).toBe(
      '{ items: { $elemMatch: { sku: |'
    );
  });
});

describe('operators', () => {
  it('follow a field, in the object they need', () => {
    const { labels, accept } = complete('{ status: |');
    expect(labels).toEqual(expect.arrayContaining(['$eq', '$in', '$exists', '$regex']));
    expect(accept('$in')).toBe('{ status: { $in: [|] }');
    expect(complete('{ status: $n|').labels).toEqual(['$ne', '$nin', '$not']);
  });

  it('follow a field inside its braces, and the next one after a comma', () => {
    expect(complete('{ total: { $g|').accept('$gte')).toBe('{ total: { $gte: |');
    expect(complete('{ total: { $gte: 5, |').labels).toContain('$lt');
    expect(complete('{ total: { $not: { |').labels).toContain('$lt');
  });

  it('that join filters are offered where a filter starts', () => {
    expect(complete('{ $o|').accept('$or')).toBe('{ $or: [{ | }]');
    expect(complete('{ total: { $o|').labels).toEqual([]);
  });

  it('make text the filter reader takes', () => {
    const { labels, accept } = complete('{ total: |');
    for (const label of labels) {
      const text = `${accept(label)} }`;
      const needsValue = text.includes(': | }');
      const result = readObjectText(text.replace('|', needsValue ? '1' : ''));
      expect(result, label).toMatchObject({ ok: true });
    }
  });
});

describe('a sort or a projection', () => {
  it('has fields and no operators, at the top only', () => {
    expect(complete('{ |', 'fields').labels).toEqual(FIELD_NAMES);
    expect(complete('{ status: |', 'fields').labels).toEqual([]);
    expect(complete('{ status: { |', 'fields').labels).toEqual([]);
  });
});
