import { describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { mongoQueryModes } from './queryModes';

const mode = mongoQueryModes.mongo;
const config = (mongoOptions?: ConnectionConfig['mongoOptions']) =>
  ({ id: 'c', name: 'c', dialect: 'mongodb', mongoOptions }) as ConnectionConfig;

describe('the mongo query mode', () => {
  it('runs all statements in order, with their lines', () => {
    expect(mode?.console?.parseBlocks('db.a.find()\n\ndb.b.find({\n})')).toEqual([
      { raw: 'db.a.find()', startLine: 1, endLine: 1 },
      { raw: 'db.b.find({\n})', startLine: 3, endLine: 4 }
    ]);
  });

  it('keeps text with a mistake whole, so that none of it runs', () => {
    const text = 'db.a.drop()\ndb.b.find({';
    expect(mode?.console?.parseBlocks(text)).toMatchObject([{ raw: text }]);
  });

  it('finds the statement at the cursor, two on one line included', () => {
    const text = 'db.a.find(); db.b.find()\ndb.c.find()';
    const at = (line: number, column?: number) =>
      mode?.console?.getBlockAtLine(text, line, column)?.text;
    expect(at(1, 3)).toBe('db.a.find();');
    expect(at(1, 20)).toBe('db.b.find()');
    expect(at(2)).toBe('db.c.find()');
  });

  it('says where the first mistake is', () => {
    expect(mode?.findProblem?.('db.a.find()')).toBeUndefined();
    const text = 'db.a.fnd()';
    const problem = mode?.findProblem?.(text);
    expect(problem?.message).toMatch(/\S/);
    expect(text.slice(problem?.start, problem?.end)).toContain('fnd');
  });

  it('asks before a dangerous command unless the connection switched that off', () => {
    const drop = 'db.orders.drop()';
    expect(mode?.destructiveConfirm?.(drop, config())).toMatchObject({
      title: 'Run drop?',
      scope: 'db.orders.drop()'
    });
    expect(mode?.destructiveConfirm?.(drop, config({ confirmDangerous: false }))).toBeNull();
    expect(mode?.destructiveConfirm?.('db.orders.find()', config())).toBeNull();
  });
});
