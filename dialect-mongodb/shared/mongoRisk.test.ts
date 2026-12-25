import { describe, expect, it } from 'vitest';
import { assessMongoRisk, mongoRunQuestion, mongoRunRefusal } from './mongoRisk';

describe('assessMongoRisk', () => {
  it.each([
    ['db.orders.find()', 'read'],
    ['db.orders.insertOne({ a: 1 })', 'write'],
    ['db.orders.drop()', 'destructive'],
    ['db.orders.find(); db.orders.deleteMany({})', 'destructive'],
    ['db.orders.', 'destructive']
  ])('%s is %s', (text, risk) => {
    expect(assessMongoRisk(text)).toBe(risk);
  });
});

describe('mongoRunRefusal', () => {
  it('refuses a mistake, and what no connection or only a read-only one does not run', () => {
    expect(mongoRunRefusal('db.a.find(', false)).toMatch(/^Line 1, column \d+: /);
    expect(mongoRunRefusal('db.a.find({ $_internalX: 1 })', false)).toMatch(/\$_internalX/);
    expect(mongoRunRefusal('db.a.find(); db.a.insertOne({})', true)).toMatch(/read-only/);
  });

  it('refuses nothing else', () => {
    expect(mongoRunRefusal('db.a.insertOne({}); db.a.drop()', false)).toBeUndefined();
    expect(mongoRunRefusal('db.a.find()', true)).toBeUndefined();
  });
});

describe('mongoRunQuestion', () => {
  it('names only the commands that need a yes, and why', () => {
    expect(mongoRunQuestion('db.a.find(); db.a.drop()')).toMatchObject({
      kinds: ['drop'],
      commands: ['db.a.drop()'],
      reasons: [expect.stringMatching(/\S/)]
    });
  });

  it('knows when everything it asks about only reads', () => {
    const reads = 'db.a.find({ $where: "this.a > 1" })';
    expect(mongoRunQuestion(reads)?.onlyReads).toBe(true);
    expect(mongoRunQuestion(`${reads}; db.a.drop()`)?.onlyReads).toBe(false);
    expect(mongoRunQuestion('db.a.drop()')?.onlyReads).toBe(false);
  });

  it('names the database that would be deleted', () => {
    expect(mongoRunQuestion('db.dropDatabase()', 'shop')?.reasons).toEqual([
      'It deletes the whole database "shop".'
    ]);
  });

  it('asks nothing for reads, or for text the worker refuses anyway', () => {
    expect(mongoRunQuestion('db.a.find()')).toBeUndefined();
    expect(mongoRunQuestion('db.a.drop(')).toBeUndefined();
  });

  it('shows no password', () => {
    const question = mongoRunQuestion(
      'db.runCommand({ createUser: "b", pwd: "s3cret", roles: [] })'
    );
    expect(question?.commands.join()).toContain('createUser');
    expect(question?.commands.join()).not.toContain('s3cret');
  });
});
