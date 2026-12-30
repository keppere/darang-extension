import { describe, expect, it } from 'vitest';
import { widgetQueryOf } from './widgetQuery';

describe('widgetQueryOf (ES-37)', () => {
  it('keeps the language of a query that is not SQL', () => {
    expect(widgetQueryOf('FROM a', { queryMode: 'esql', targetIndex: 'b' })).toEqual({
      sql: 'FROM a',
      queryMode: 'esql'
    });
    expect(widgetQueryOf('GET a/_search', { queryMode: 'dsl' })).toEqual({
      sql: 'GET a/_search',
      queryMode: 'dsl'
    });
    expect(widgetQueryOf('SELECT 1', { queryMode: 'sql' })).toEqual({ sql: 'SELECT 1' });
    expect(widgetQueryOf('SELECT 1', {})).toEqual({ sql: 'SELECT 1' });
  });

  it.each([
    ['{"size":1}', 'POST logs/_search\n{"size":1}'],
    ['# recent\n{"size":1}', '# recent\nPOST logs/_search\n{"size":1}'],
    ['/* a */ // b\nGET /_search\n{}', '/* a */ // b\nGET logs/_search\n{}'],
    ['GET /_search?q=a\n{}', 'GET logs/_search?q=a\n{}'],
    ['GET other/_search', 'GET other/_search'],
    ['GET _cat/indices', 'GET _cat/indices']
  ])('writes the index of the toolbar into %j when it names none', (query, sql) => {
    expect(widgetQueryOf(query, { queryMode: 'dsl', targetIndex: 'logs ' }).sql).toBe(sql);
  });
});
