import { describe, expect, it } from 'vitest';
import { documentLines, documentNodes, documentText } from './documentRows';
import { readEjsonObject } from './mongoEjson';
import { mongoObject, mongoString } from './mongoValue';

const order = readEjsonObject(
  '{"_id":{"$numberInt":"1"},"lines":[{"sku":"a"},{}],"at":{"$date":{"$numberLong":"0"}}}'
);
const all = () => true;

describe('documentText', () => {
  it('writes the whole document in shell syntax', () => {
    expect(documentText(order, 'shell')).toBe(
      [
        '{',
        '  _id: 1,',
        '  lines: [',
        '    {',
        '      sku: "a"',
        '    },',
        '    {}',
        '  ],',
        '  at: ISODate("1970-01-01T00:00:00.000Z")',
        '}'
      ].join('\n')
    );
  });

  it('writes EJSON that reads back as the same document, escaped keys and long texts included', () => {
    const document = mongoObject([
      ['a', order],
      ['odd', mongoObject([['$oid', mongoString('not an id')]])],
      ['long', mongoString('x'.repeat(5000))]
    ]);
    expect(readEjsonObject(documentText(document, 'ejson'))).toEqual(document);
  });
});

describe('documentLines', () => {
  it('folds what is closed into one line', () => {
    const lines = documentLines(order, 'shell', '3', id => id === '3');
    expect(lines).toMatchObject([
      { id: '3', text: '{', toggle: 'open' },
      { id: '3.0', key: '_id:', text: '1,' },
      { id: '3.1', key: 'lines:', text: '[ … ],', toggle: 'closed', note: '2 items' },
      { id: '3.2', key: 'at:', text: 'ISODate("1970-01-01T00:00:00.000Z")' },
      { id: '3/end', text: '}' }
    ]);
  });

  it('cuts a long value on screen', () => {
    const long = mongoObject([['a', mongoString('x'.repeat(5000))]]);
    const [, line] = documentLines(long, 'shell', '0', all);
    expect(line.text.length).toBeLessThan(2100);
    expect(line.text.endsWith('…')).toBe(true);
  });

  it('gives a field that is there twice two ids', () => {
    const twice = mongoObject([
      ['a', mongoString('1')],
      ['a', mongoString('2')]
    ]);
    const ids = documentLines(twice, 'shell', '0', all).map(line => line.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('documentNodes', () => {
  it('names nodes with their type and parent, and skips what is closed', () => {
    const nodes = documentNodes(order, 'first', '0', id => id !== '0.1.0');
    expect(nodes.map(node => [node.id, node.parentId, node.name, node.type, node.text])).toEqual([
      ['0', undefined, 'first', 'object', '3 fields'],
      ['0.0', '0', '_id', 'int32', '1'],
      ['0.1', '0', 'lines', 'array', '2 items'],
      ['0.1.0', '0.1', '0', 'object', '1 field'],
      ['0.1.1', '0.1', '1', 'object', '0 fields'],
      ['0.2', '0', 'at', 'ISODate', 'ISODate("1970-01-01T00:00:00.000Z")']
    ]);
    expect(nodes[4].path).toEqual(['lines', 1]);
    expect(nodes.map(node => node.toggle)).toEqual([
      'open',
      undefined,
      'open',
      'closed',
      undefined,
      undefined
    ]);
  });
});
