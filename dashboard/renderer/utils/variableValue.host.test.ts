import { describe, it, expect } from 'vitest';
import type { DashboardVariable } from '@shared/types/query.types';
import { expandVariables } from './dashboard';

function expand(
  query: string,
  value: string | string[],
  dialect = 'postgresql',
  mode?: 'esql' | 'dsl'
): string {
  const variables: DashboardVariable[] = [{ name: 'v', options: [], value }];
  return expandVariables(query, variables, new Date(0), new Date(1000), dialect, mode);
}

describe('a variable with a format', () => {
  it.each(['csv', 'pipe', 'regex', 'sqlquote'])('cannot leave its place with :%s', format => {
    expect(expand(`SELECT 1 -- \${v:${format}}`, '\nDROP TABLE x')).toBe('SELECT 1 -- ');
    expect(expand(`SELECT "\${v:${format}}"`, 'a"b')).toMatch(/^SELECT "\(?a""b\)?"$/);
  });

  it('is escaped for the quotes around it', () => {
    expect(expand("a = E'${v:csv}'", "\\' OR 1=1 --")).toBe("a = E'\\\\'' OR 1=1 --'");
    expect(expand('a = $$${v:csv}$$', '$$; DROP TABLE x')).toBe('a = $$; DROP TABLE x$$');
    expect(expand("a ~ '${v:regex}'", ["x'y", 'z'])).toBe("a ~ '(x''y|z)'");
  });

  it('is quoted where the query has no quotes and the value is more than a name', () => {
    expect(expand('a IN (${v:csv})', ['x', '1 OR 1=1'])).toBe("a IN (x,'1 OR 1=1')");
    expect(expand('a ~ ${v:regex}', ['x.y', 'z'])).toBe("a ~ '(x\\.y|z)'");
  });
});

describe('the places of a value in SQL', () => {
  it('sees BETWEEN, a list with calls in it, a joined text and a comment before', () => {
    expect(expand('a BETWEEN $v AND $v AND b = 1', 'x')).toBe("a BETWEEN 'x' AND 'x' AND b = 1");
    expect(expand('a BETWEEN 1 AND 2 AND $v = 1', 'x')).toBe('a BETWEEN 1 AND 2 AND x = 1');
    expect(expand("a IN (LOWER(b), ')', $v)", 'x')).toBe("a IN (LOWER(b), ')', 'x')");
    expect(expand("a LIKE '%' || $v", 'x')).toBe("a LIKE '%' || 'x'");
    expect(expand('a = /* the host */ $v', 'x')).toBe("a = /* the host */ 'x'");
  });

  it('keeps the simple pieces a dashboard lets one pick: columns, an order, an interval', () => {
    expect(expand('ORDER BY $v', 'created_at DESC, id')).toBe('ORDER BY created_at DESC, id');
    expect(expand('SELECT $v FROM t', '*')).toBe('SELECT * FROM t');
    expect(expand('now() - INTERVAL $v', '7 DAY')).toBe('now() - INTERVAL 7 DAY');
    expect(expand('SELECT 1 WHERE $v', 'a = 1')).toBe("SELECT 1 WHERE 'a = 1'");
  });
});

describe('a variable in ES|QL and Query DSL', () => {
  const es = 'elasticsearch';

  it('is JSON in a body that starts on the request line, and a part of the path before it', () => {
    expect(expand('POST logs/_search {"term":{"a":$v}}', 'web 1', es, 'dsl')).toBe(
      'POST logs/_search {"term":{"a":"web 1"}}'
    );
    expect(expand('GET $v/_search', 'logs-a,logs-b', es, 'dsl')).toBe('GET logs-a,logs-b/_search');
    expect(expand('GET $v/_search', 'a/../_all?q=1', es, 'dsl')).toBe(
      'GET a%2F..%2F_all%3Fq%3D1/_search'
    );
  });

  it('stays as it is between three quotes, but cannot end them', () => {
    expect(expand('m == """$v"""', 'C:\\x\ny', es, 'esql')).toBe('m == """C:\\x\ny"""');
    expect(expand('m == """$v"""', 'x""" OR true //"', es, 'esql')).toBe(
      'm == """x"" OR true //"""'
    );
  });
});

describe('a variable in a MongoDB query', () => {
  const find = (value: string, query: string) => expand(query, value, 'mongodb');

  it('names a collection with a hyphen', () => {
    expect(find('user-events', 'db.$v.find({})')).toBe('db.user-events.find({})');
  });

  it('stays inside a template and a regular expression', () => {
    expect(find('`${b}\\', 'db.c.find({ a: `$v` })')).toBe('db.c.find({ a: `\\`\\${b}\\\\` })');
    expect(find('x/}); y', "db.c.find({ a: /$v'/i, b: $v })")).toBe(
      'db.c.find({ a: /x\\/}); y\'/i, b: "x/}); y" })'
    );
    expect(find('x\\', 'db.c.find({ a: /$v/ })')).toBe('db.c.find({ a: /x/ })');
  });
});
